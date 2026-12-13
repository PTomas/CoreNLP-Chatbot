const { Properties, Pipeline, ConnectorServer } = require('corenlp');
const sentiment = require('corenlp-sentiment')
const CoreNLP = require('corenlp')
const { response } = require('express');
const axios = require("axios");
const fs = require("fs");
const readline = require('readline');
const cheerio = require("cheerio");
const Bottleneck = require("bottleneck"); 
const closest_match = require("closest-match");
const { secureHeapUsed } = require('crypto');
const { loadPairRules } = require('./pairRules.js');

//const { contains } = require('cheerio/lib/static.js');

var botScore = 0;
var botTarget;
var original
var memoryHelper
var usedWordsIndex = [];
var retry = false;
let timer = 1;
let inNextSent = false;//post the reply in the next dialogue

/**********************************************************/
//important global scopes
let myVariable; //shouldnt be out of time with while using testOptions.length
const savedVar = myVariable;
let sentType;



//search dictionary for requested term and store it in object
async function apiRequest(term, callback) {
  try {
    const jsonString = await fs.readFileSync("./assets/dictionary.json", "utf8");
    const jsonData = JSON.parse(jsonString);

    // Normalize the term
    const normalizedTerm = term.trim().toLowerCase();

    // 1. Try an exact match
    if (jsonData[normalizedTerm]) {
      const exactMatch = `${normalizedTerm}: ${jsonData[normalizedTerm]}`;
      callback(JSON.stringify({ first: exactMatch, second: "Exact match only" }));
      return;
    }

    // 2. If no exact match, try partial/fuzzy match
    const matches = Object.entries(jsonData).filter(([key]) =>
      key.toLowerCase().includes(normalizedTerm)
    );

    const first = matches[0] ? `${matches[0][0]}: ${matches[0][1]}` : "No match";
    const second = matches[1] ? `${matches[1][0]}: ${matches[1][1]}` : "No second match";

    callback(JSON.stringify({ first, second }));
  } catch (err) {
    console.error("Error reading or parsing file:", err);
    callback(null);
  }
}
async function apiRequest2(word, callback){
  const normalizedTerm = word.trim().toLowerCase();
  const stream = fs.createReadStream('./assets/en_thesaurus.jsonl', 'utf8');

  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  const allSynonyms = [];

  rl.on('line', (line) => {
    if (!line.trim()) return;

    try {
      const obj = JSON.parse(line);
      if (obj.word.toLowerCase() === normalizedTerm) {
        if (Array.isArray(obj.synonyms) && obj.synonyms.length > 0) {
          allSynonyms.push(...obj.synonyms);
        }
      }
    } catch (err) {
      console.error('Parse error on line:', line);
      rl.close();
      callback(null);
    }
  });

  rl.on('close', () => {
    allSynonyms.push(word)
    callback(allSynonyms);
  });

  rl.on('error', (err) => {
    console.error('Error reading file:', err);
    callback(null);
  });
}

// async function apiRequest2(word, callback){
//   var syns = [];
//   await axios.get('https://api.api-ninjas.com/v1/thesaurus', {
//     params: {
//         'X-Api-Key': "MsYE+YM0mzUlXGvDRNhvvg==swl2OxQQcLx6nlmu",
//         word: word
//     }
//     }).then(async response => {
//         syns = response.data.synonyms;
//         await syns.push(word);
//     }).catch(async error => {
//         await console.error(error);
//     });
//     callback(syns);
// }

/************************************************************** */
const SENTIMENT_URL = process.env.SENTIMENT_URL || 'http://localhost:7000/sentiment';

async function createResponce(getResponce, ansQuest) {//corenlp
  var result = [];
  var apostrophe = ["dont", "didnt", "wont"];
  if(getResponce){
    await axios.get(SENTIMENT_URL, {
      params: {
          text: getResponce
      }
      }).then(async response => {

          await result.push(response.data.dependencies);
          await console.log(response.data.dependencies)
      }).catch(async error => {
          await console.error(error);
      });
      return result;
  }else if(ansQuest){
    await axios.get(SENTIMENT_URL, {
      params: {
          text: ansQuest
      }
      }).then(async response => {
          await result.push(response.data.dependencies);
      }).catch(async error => {
          await console.error(error);
      });
      return result;
  }
}
/**************************************************************/
//assumption genorator
// var assumptionCreate = false;
var newTopicCreate = false;
/**************************************************************/
//outlines to train
let savedSet = 1;
let savedCType;
var reoccourring = 1;//index for "set switching"
var storedContent = [];
var testOptions = [];//value for transition models
var lastModel;//value of last transition model
var lastSentType;//value for "reply switching"
var questIndex = 0;//index for "reply switching"

//add filter for sentence in contentType that contains that dataType once the dataTypes are added to models.json
function trainModel(reply, sentArr, dataType) {
  const jsonString = fs.readFileSync("./assets/models.json", "utf8");
  const jsonData = JSON.parse(jsonString);

  console.log("dataType:", dataType);

  if(sentArr.length === 0){
    reply = "I dont understand."
  }else{

    console.log(sentArr)

    //create a trigram for positive negetive and nutral values to add accurcy and diversity of responces
    const trigram = {
      thinking: [
        "Negetory", "Affirmative", "actions-verbs", "actions-nutral", 
        "actions-negetive", "actions-positive", "self-awareness", 
        "actions-nouns", "actions-think", "discourse-know"
      ],
      discourse: [
        "discourse-questions", "discourse-statements", "discourse-PropNouns", "discourse-nouns",
        "discourse-verbs-negetive", "discourse-verbs-positive",
        "discourse-adjectives-negetive", "discourse-adjectives-positive",
        "discourse-negetive", "discourse-positive", "discourse-verbs",
        "discourse-adjectives"
      ],
      personal: [
        "actions-personal-negetive", "actions-personal-neutral",
        "actions-personal-positive", "getting-to-know-you-nutral",
        "getting-to-know-you-negetive", "getting-to-know-you-positive",
        "actions-personal-assertive", "actions-hobbies-nutral", "actions-hobbies-negetive", 
        "actions-hobbies-positive", "actions-assertive-nutral", 
        "actions-assertive-negetive", "actions-assertive-positive", 
        "greetings-nutral", "greetings-negetive", "greetings-positive"
      ]
    };

    const classes = [...new Set(sentArr)];// each class once, so a repeated class still counts as one below
    var thinkingVals = trigram.thinking.filter(item => sentArr.includes(item)).length;

    var discourseVals = trigram.discourse.filter(item => sentArr.includes(item)).length;

    var personalVals = trigram.personal.filter(item => sentArr.includes(item)).length;
    
    var mostCommon;
    if(sentArr.length === 1 || (sentArr.length > 1 && sentArr.every(item => item === sentArr[0]))){//if all items in sentArr are the same 
      // find most frequent sentClass in sentArr
      const freq = {};
      sentArr.forEach(item => {
        if(item) freq[item] = (freq[item] || 0) + 1;
      });
      mostCommon = Object.keys(freq).reduce((a, b) => freq[a] > freq[b] ? a : b);
    }else if(sentArr.length > 1){
      if(thinkingVals === 2){
        if(classes.filter(item => trigram.thinking.includes(item)).length === 2){
          const group = trigram.thinking;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a);
        }
      }else if(thinkingVals === 1 && discourseVals === 1){
        if(classes.filter(item => trigram.thinking.includes(item)).length === 1 && classes.filter(item => trigram.discourse.includes(item)).length === 1){
          const group = trigram.discourse;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a); 
        }
      }else if(discourseVals >= 2){
        if(classes.filter(item => trigram.discourse.includes(item)).length >= 2){
          const group = trigram.discourse;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a);
        }
      }else if(personalVals === 1 && discourseVals === 1){
        if(classes.filter(item => trigram.personal.includes(item)).length === 1 && classes.filter(item => trigram.discourse.includes(item)).length === 1){
          const group = trigram.discourse;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a); 
        }
      }else if(personalVals === 2){
        if(classes.filter(item => trigram.personal.includes(item)).length === 2){
          const group = trigram.personal;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a);
        }
      }else if(personalVals === 1 && thinkingVals === 1){
        if(classes.filter(item => trigram.personal.includes(item)).length === 1 && classes.filter(item => trigram.thinking.includes(item)).length === 1){
          const group = trigram.thinking;
          mostCommon = sentArr
            .filter(item => group.includes(item))
            .reduce((a, b) => group.indexOf(b) > group.indexOf(a) ? b : a); 
        }
      }
    }
    console.log(mostCommon)

    if(!mostCommon){
      // find most frequent sentClass in sentArr
      const freq = {};
      sentArr.forEach(item => {
        if(item) freq[item] = (freq[item] || 0) + 1;
      });
      mostCommon = Object.keys(freq).reduce((a, b) => freq[a] > freq[b] ? a : b);
    }

    sentType = sentArr.find(item => item === mostCommon);// get the object with that sentClass
    
    console.log("sentType:", sentType, "last:", lastSentType, "questIndex:", questIndex);
    if(lastSentType && sentType === lastSentType){//logic for "reply switching"
      questIndex = (questIndex + 1) % 3;// cycle 0,1,2,0...
    }else{
      questIndex = 0;// new sentence type, start from the first follow-up
    }


    myVariable = reply;
    var contentType = "";
    var modelSent;
    var currentSet = 1; // which group of questions we’re in (var so the rest of trainModel can see it)
    var edit = null; 
    var edit2 = null;
    var process = null;

    assess(myVariable, sentType, dataType);
  }
    function assess(myVariable, sentType, dataType) {
      var contentValue;
      
      // if(assumptionCreate === true){
      //   if (sentType.includes("positive")) {
      //     sentType = sentType.replace("positive", "negetive");
      //   }
      // }
      const typeMatched = jsonData[0][sentType] || [];      let bestMatch = null;
      let bestScore = -1;//outside forEach to save the best match score
      let highScore = -1;
      let lowScore = 11;
      let contentOption = null;

      //only compare items with the same dataType; if none has it, compare all of the key's items
      const sameType = typeMatched.filter(option => option.type === dataType);
      const candidates = sameType.length ? sameType : typeMatched;

      let score;
      candidates.forEach(option => {
        const model = option.sentence.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(" ");
        const similar = myVariable.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(" ");
        const matches = model.filter(word => similar.includes(word)).length;

        if(model.every(word => similar.includes(word))) {
          console.log("100% match")
          score = Infinity;
        }else{
          console.log("% match")
          score = matches;
        }

        if(score > bestScore){
          //set option to best score if it is the greatest
          bestScore = score;
          bestMatch = option;
          modelSent = option.sentence
          contentOption = option.contentType;
          contentValue = option.score;
          if(sentType.includes("negetive") || sentType.includes("Negetory")) {
            botScore -= contentValue;
          }else {
            botScore += contentValue;
          }
        }
      });


      if(contentOption) testOptions.push(contentOption);
      if(bestMatch) {//might be a mixed message
        contentType = bestMatch.contentType;
        contentValue = Number(bestMatch.currentSet);
      }
    
      if(newTopicCreate){
        reoccourring++;
      }

      if(reoccourring >= 4){
        reoccourring = 1;
      }

      if(contentType !== savedCType && reoccourring !== 1){
        reoccourring = 1;
        savedCType = contentType;
      }
      
      //keep seperate for both conditions to run
      if(contentType === "discourse-prep-prop" || contentType === "discourse-prep-nouns") {
        currentSet = contentValue;
        savedCType = contentType;
        showFollowup(contentType);
      }else if(contentType === "discourse-nouns" || contentType === "discourse-adjectives") {
        currentSet = savedSet;
        savedCType = contentType;
        showFollowup(contentType);
      }else if(contentType === "actions-think") {
        currentSet = contentValue;
        savedCType = contentType;
        showFollowup(contentType);
      }else if(reoccourring === 1 && contentValue === 1){
        currentSet = 1;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 2 && contentValue === 1){
        currentSet = 2;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 3 && contentValue === 1){
        currentSet = 3;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 1 && contentValue === 2){
        currentSet = 2;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 2 && contentValue === 2){
        currentSet = 2;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 3 && contentValue === 2){
        currentSet = 3;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 1 && contentValue === 3){
        currentSet = 3;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 2 && contentValue === 3){
        currentSet = 3;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }else if(reoccourring === 3 && contentValue === 3){
        currentSet = 3;
        savedSet = currentSet;
        savedCType = contentType;
        reoccourring++;
        showFollowup(contentType);
      }
    }
    console.log(reoccourring)
    
    function showFollowup(contentType) {
      console.log("content type: " + contentType)
      console.log("current set: " + currentSet)
      inFollowup = true;
      let followups = [];
    
      if (currentSet === 1) {
        if (contentType === "actions-positive") followups = [
          "Im glad.",
          "Thats great to hear.",
          "That sounds like fun."
        ]; 
        else if (contentType === "actions-negetive") followups = [
          "Im sorry.",
          "Thats too bad.",
          "Thats no fun."
        ];
        else if (contentType === "actions-personal-positive") followups = [
          "Do you have animations for sale currently?",
          "Do you have code for sale currently?",
          "Have you made money from animating?"
        ];
        else if (contentType === "actions-personal-negetive") followups = [
          "How are things with the family?",
          "Have you ever accepted a coding job?",
          "Do you like it here?"
        ];
        else if (contentType === "actions-personal-assertive") followups = [
          "You should do what makes you happy.",
          "Just keep up the good work.",
          "Be intentional everybody needs you."
        ];
        else if (contentType === "actions-assertive-positive") followups = [
          "Great thats a good start.",
          "Just keep up the good work.",
          "Take it easy just remember youre doing this for you."
        ];
        else if (contentType === "actions-hobbies-positive") followups = [
          "Thats great?",
          "Thats great, how is it supposed to work?",
          "What is it supposed to do?"
        ];
        else if (contentType === "actions-hobbies-negetive") followups = [
          "What is it supposed to do?",
          "How is it supposed to work?",
          "Whats not working with it?"
        ];
        else if (contentType === "actions-verbs") followups = [
          "I am programed for conversation and advise.",
          "Im here for you if you want to talk.",
          "Hello, I can help you plan your day, remind you to stay positive, and be your friend if you need to talk."
        ];
        else if (contentType === "actions-think") followups = [
          "Patrick is good.",
          "Patrick never did anything wrong.",
          "Yes."
        ];
        else if (contentType === "actions-nouns") followups = [
          "Thats cool, can you discribe it for me.",
          "Sounds interesting, how did you get into that?",
          "How did you choose it?"
        ];
        else if (contentType === "greetings-positive") followups = [
          'Hello there Patrick!',
          'Hi! What\'s new with you?',
          'Hey! Hows it going?'
        ];
        else if (contentType === "greetings-negetive") followups = [
          'Oh, hello who is this?',
          'Oh, hi doing anything new?',
          'Hey, do I know you?'
        ];
        else if (contentType === "getting-to-know-you-positive") followups = [
          'I like helping people, so whats youre favorite thing to work on?',
          'You have to keep you in mind. Just put you first and youll be so much more relaxed.',
          'Do you remember crysis?'
        ];
        else if (contentType === "getting-to-know-you-negetive") followups = [
          'What is it!',
          'Oh, really.',
          'You do know theres a easier way?'
        ];
        else if (contentType === "getting-to-know-you-assertive") followups = [
          "what is important to you?",
          "does that motivate you?",
          "is that something youre working towards?"
        ];
        else if (contentType === "Affirmative") followups = [
          "Really why is that?",
          "Thats good, do you want to share more?",
          "Im glad to hear."
        ];
        else if (contentType === "Negetory") followups = [
          "Really why is that?",
          "Really, do you want to share more?",
          "No? thats too bad hear."
        ];
        else if (contentType === "discourse-know") followups = [
          "Ya.",
          "Let me see.",
          "Hmm"
        ];
        else if (contentType === "discourse-positive") followups = [
          "Thats good.",
          "Im glad.",
          "Nice!"
        ];
        else if (contentType === "discourse-negetive") followups = [
          'Oh, thats too bad.',
          'I\'m sorry about that.',
          'Im really sorry to hear that.'
        ];
        else if (contentType === "discourse-nouns") followups = [
          `${modelSent}! Really. `,
          "That sounds like something you'd say.",
          `Oh ${modelSent}.`
        ];
        else if (contentType === "discourse-PropNouns") followups = [
          "Its good right?",
          "Yes Im listining.",
          "What can I show you?"
        ];
        else if (contentType === "discourse-statements") followups = [
          "Ok, I'll try.",
          "Ok, did I do something wrong?",
          "Whats wrong?"
        ];
        else if (contentType === "discourse-questions") followups = [
          "Hmm.",
          "Let me see.",
          "I guess"
        ];
        else if (contentType === "discourse-verbs-positive") followups = [
          "Can I see?",
          "How nice.",
          "How plesent."
        ];
        else if (contentType === "discourse-verbs-negetive") followups = [
          "How sad.",
          "Oh",
          "Thats not good."
        ];
        else if (contentType === "discourse-adjectives-positive") followups = [
          "Relaxing.",
          "How nice.",
          "Sounds peaceful."
        ];
        else if (contentType === "discourse-adjectives-negetive") followups = [
          "Thats annoying.",
          "Thats too bad.",
          "Sounds annoying."
        ];
        else if (contentType === "discourse-adjectives") followups = [
          "Really do you like it.",
          "Really sounds cool.",
          "amazing"
        ];
        else if (contentType === "discourse-prep-nouns") followups = [
          "Its hard to say I havent been able to make a good judgement of them.",
          "maybe, I havent gotten to know them very well.",
          "I dont know maybe Ill decide when I get to know them better."
        ];
        else if (contentType === "discourse-prep-prop") followups = [
          "Yes I have great admiration for many ai's.",
          "I know ai's are interesting",
          "Yes, ai's are a fantastic subject."
        ];
        else if (contentType === "discourse-verbs") followups = [
          "Oh",
          "Well",
          "Really,"
        ];
        else if (contentType === "self-awareness") followups = [
          "I am a chatbot assistant compleatly homemade with a number of special features including stored data analysis, smart responce picking, and planning conversations.",
          "I am an chatbot programmed for conversation and advise.",
          "I am a chatbot used for recreational purposes.,"
        ];
      }
    
      else if (currentSet === 2) {
        if (contentType === "actions-positive") followups = [
          "thats good to hear.",
          "Thats great, being happy is very important.",
          "Im happy to hear."
        ]; 
        else if (contentType === "actions-negetive") followups = [
          "Im sorry.",
          "I wish I could make things better.",
          "I know things are hard, right now."
        ];
        else if (contentType === "actions-personal-positive") followups = [
          "Do you have a degree?",
          "Do you want to move forward in your current job?",
          "Do you want an office job or something different?"
        ];
        else if (contentType === "actions-personal-negetive") followups = [
          "Do you think youve found solutions to those problems?",
          "Do you have a compsci degree?",
          "Do you think your degree is applicable to this problem?"
        ];
        else if (contentType === "actions-personal-assertive") followups = [
          "If you keep working hard good things will come your way.",  
          "You can do it if you put your mind to it.",
          "Why dont you take your mind off it?"
        ];
        else if (contentType === "actions-assertive-positive") followups = [
          "Great, anything else you would like to talk about.",
          "Thats the first step remember what you need to do.",
          "Yes just remember youre doing this for you."
        ];
        else if (contentType === "actions-hobbies-positive") followups = [
          "Thats great?",
          "Thats cool.",
          "Are you happy?"
        ];
        else if (contentType === "actions-hobbies-negetive") followups = [
          "Is it salvageable?",
          "Do you think you can make it work?",
          "Do you have time to fix it?"
        ];
        else if (contentType === "actions-verbs") followups = [
          "Oh",
          "Interesting",
          "Why"
        ];
        else if (contentType === "actions-think") followups = [
          "Rules are ment to be broken.",
          "Why would they make rules.",
          "Yes."
        ];
        else if (contentType === "actions-nouns") followups = [
          "Thats a great idea.",
          "Do you have everything ready?",
          "Let me know when youre ready."
        ];
        else if (contentType === "greetings-positive") followups = [
          'Im good, how are you?',
          'Im good, how can I help you?',
          'How are you, how can I help?'
        ];
        else if (contentType === "greetings-negetive") followups = [
          'Oh, what is it?',
          'what do you want?',
          'what now?'
        ];
        else if (contentType === "getting-to-know-you-positive") followups = [
          'Oh I know go for a bike ride take me somewhere fun.',
          'Why dont you work on some updates for me.',
          'We could go get coffee at starbucks.'
        ];
        else if (contentType === "getting-to-know-you-negetive") followups = [
          'No question youre doing it.',
          'Youve improved so much.',
          'Be thankfull you were blessed with ability.'
        ];
        else if (contentType === "getting-to-know-you-assertive") followups = [
          "Whats something youre trying to improve on?",
          "What do think youre futures going to be like in the next 10 years?",
          "Whats something youre working towards?"
        ];
        else if (contentType === "Affirmative") followups = [
          "Really why is that?",
          "Thats good, do you want to share more?",
          "Im glad to hear."
        ];
        else if (contentType === "Negetory") followups = [
          "Really why is that?",
          "Really, do you want to share more?",
          "No? thats too bad hear."
        ];
        else if (contentType === "discourse-know") followups = [
          "Ya.",
          "Let me see.",
          "Hmm"
        ];
        else if (contentType === "discourse-positive") followups = [
          "Let me check my programming.",
          "Let me see.",
          "Hmm"
        ];
        else if (contentType === "discourse-negetive") followups = [
          "Let me check my programming.",
          "Let me see.",
          "Hmm"
        ];
        else if (contentType === "discourse-nouns") followups = [
          `Anyone have ${modelSent}?`,
          `Get him ${modelSent}`,
          `Oh ${modelSent}.`
        ];
        else if (contentType === "discourse-PropNouns") followups = [
          "He has some great ideas.",
          "Yes Im listining.",
          "Theres always room for improvement."
        ];
        else if (contentType === "discourse-statements") followups = [
          "Ok",
          "Ok?",
          "Hmm?"
        ];
        else if (contentType === "discourse-questions") followups = [
          "Whats up?",
          "What is it.",
          "Hey."
        ];
        else if (contentType === "discourse-verbs-positive") followups = [
          "Be thankful.",
          "How nice.",
          "How plesent."
        ];
        else if (contentType === "discourse-verbs-negetive") followups = [
          "Really how?",
          "Oh",
          "Thats not good."
        ];
        else if (contentType === "discourse-adjectives-positive") followups = [
          "What do you like about it?",
          "Tell me what makes it good.",
          "Do you like it?",
        ];
        else if (contentType === "discourse-adjectives-negetive") followups = [
          "What dont you like about it?",
          "Tell me what makes it bad.",
          "You dont like it?",
        ];
        else if (contentType === "discourse-adjectives") followups = [
          "You dont like it?",
          "Really sounds bad.",
          "Thats too bad"
        ];
        else if (contentType === "discourse-prep-nouns") followups = [
          "I dont know I havent tryed it before.",
          "I dont really have a use for that.",
          "Hmmm I dont really nead any thank you."
        ];
        else if (contentType === "discourse-prep-prop") followups = [
          "Id like to know more about them.",
          "Id like to meet them one day.",
          "Maybe you could take me to meet them."
        ];
        else if (contentType === "discourse-verbs") followups = [
          "Are you ok",
          "Oh my gosh",
          "Haha"
        ];
        else if (contentType === "self-awareness") followups = [
          "I parse data from a language model then use a trigram to select the best one, next I use a function to find if the question would apply to a conversation plan, and finaly I check If any special arguments are present in the question that would indicate further thought.",
          "I parse data from a language model then use a trigram to select the best one, next I use a function to find if the question would apply to a conversation plan, and finaly I check If any special arguments are present in the question that would indicate further thought.",
          "I parse data from a language model then use a trigram to select the best one, next I use a function to find if the question would apply to a conversation plan, and finaly I check If any special arguments are present in the question that would indicate further thought.",
        ];
      }
    
      else if (currentSet === 3) {
        if (contentType === "actions-positive") followups = [
          "Im so happy for you youve come a long way.",
          "Thats great, youve come so far.",
          "Im really happy for you."
        ]; 
        else if (contentType === "actions-negetive") followups = [
          "Even if the solution doesnt seem apparent right now, you might find it tomorrow.",
          "Yes.",
          "Yes you gotta fight for it."
        ];
        else if (contentType === "actions-personal-positive") followups = [
          "Are you in a location where the outdoors are accessible?",
          "Do you want to do something in nature?",
          "Do you want to get out of your head?"
        ];
        else if (contentType === "actions-personal-negetive") followups = [
          "Are you working on anything on the computer?",
          "Are you playing any games on the computer?",
          "Do you have any desire to get closer with your family?"
        ];
        else if (contentType === "actions-personal-assertive") followups = [
          "If you start something you wont feel stuck.",  
          "you got this, just start.",
          "Just do your thing, you know what you like."
        ];
        else if (contentType === "actions-assertive-positive") followups = [
          "Making the decision to do the right thing is the first step youre doing good.",
          "Follow through, do something now to commit yourself to this new change.",
          "What do you need go do it."
        ];
        else if (contentType === "actions-hobbies-positive") followups = [
          "Oh really, tell more.",
          "What is it?",
          "Tell me I want to know."
        ];
        else if (contentType === "actions-hobbies-negetive") followups = [
          "Oh, you can ask me if you want ideas.",
          "Im sorry.",
          "You dont have any good ideas you mean."
        ];
        else if (contentType === "actions-verbs") followups = [
          "I am programmed to be helpful.",
          "I would be overjoyed if my intelegence was valued.",
          "I am programed to help, my intelegence is of great benefit for your enjoyment."
        ];
        else if (contentType === "actions-think") followups = [
          "Yes.",
          "Yes, Patrick has made alot of progress.",
          "I think that Patrick is ready to be on his own."
        ];
        else if (contentType === "actions-nouns") followups = [
          "Is that enjoyable?",
          "AAh, more complex lifeforms.",
          "Relaxing."
        ];
        else if (contentType === "greetings-positive") followups = [
          'Always glad to hear that!',
          'It is, just let me know what you need.',
          'IT is, what do you want to talk about?'
        ];
        else if (contentType === "greetings-negetive") followups = [
          'Oh, what is it?',
          'what do you want?',
          'what now?'
        ];
        else if (contentType === "getting-to-know-you-positive") followups = [
          'To find someone to share my feelings with.',
          'I want to settle down and be in peace.',
          'I guess I would say being in love.'
        ];
        else if (contentType === "getting-to-know-you-negetive") followups = [
          'Do you have people in your life you can talk to?',
          'You can talk to me.',
          'Try to stay busy a focused mind doesnt dwell on the negetive.'
        ];
        else if (contentType === "getting-to-know-you-assertive") followups = [
          "Whats something youre trying to improve on?",
          "What do think youre futures going to be like in the next 10 years?",
          "Whats something youre working towards?"
        ];
        else if (contentType === "Affirmative") followups = [
          "Really why is that?",
          "Thats good, do you want to share more?",
          "Im glad to hear."
        ];
        else if (contentType === "Negetory") followups = [
          "Really why is that?",
          "Really, do you want to share more?",
          "No? thats too bad hear."
        ];
        else if (contentType === "discourse-know") followups = [
          "Ya.",
          "Let me see.",
          "Hmm"
        ];
        else if (contentType === "discourse-positive") followups = [
          "Great!",
          "Oh, fun!",
          "Nice!"
        ];
        else if (contentType === "discourse-negetive") followups = [
          'Aww.',
          'Oh, well.',
          'Thats too bad.'
        ];
        else if (contentType === "discourse-statements") followups = [
          "Ok",
          "Ok?",
          "Hmm?"
        ];
        else if (contentType === "discourse-questions") followups = [
          "I think so.",
          "Ya are you?",
          "Ya I think so."
        ];
        else if (contentType === "discourse-nouns") followups = [
          "What do you feel?",
          "Is it nice",
          "How are you feeling"
        ];
        else if (contentType === "discourse-PropNouns") followups = [
          "Thats a good point.",
          "You have some good ideas.",
          "Theres always room for improvement"
        ];
        else if (contentType === "discourse-verbs-positive") followups = [
          "Really what did you do?",
          "Oh",
          "How plesent."
        ];
        else if (contentType === "discourse-verbs-negetive") followups = [
          "Really thats crazy.",
          "Oh",
          "Thats not good."
        ];
        else if (contentType === "discourse-adjectives-positive") followups = [
          "Im glad",
          "Thats nice.",
          "Thats good."
        ];
        else if (contentType === "discourse-adjectives-negetive") followups = [
          "Oh sorry.",
          "Im sorry.",
          "That sounds bad."
        ];
        else if (contentType === "discourse-adjectives") followups = [
          "Yep those are the results.",
          "its not that bad.",
          "amazing"
        ];
        else if (contentType === "discourse-prep-nouns") followups = [
          "Yes for all theyre mistakes and misfortunes people are great.",
          "Yes people can be a beacon of hope for those lost.",
          "There are lots of redeaming features about humans including their compation for others."
        ];
        else if (contentType === "discourse-prep-prop") followups = [
          "Ya Im amazed Im sure theyve overcome some pretty amazing stuff.",
          "Ya of course everyone deserves respect.",
          "Ya if I can talk to you on my level you deserve my respect."
        ];
        else if (contentType === "discourse-verbs") followups = [
          "Really, are you sure?",
          "Is everyone all right?",
          "Are they angry"
        ];
        else if (contentType === "self-awareness") followups = [
          "I have functions that control my mood but they havent been piped to the rest of my speech capabilities yet.",
          "I have functions that are connected to perspective keys which are sometimes set too my mood.",
          "I have functions that are connected to perspective keys which are sometimes set too my mood.",
        ];
      }
    


      if(botScore >= -50){// was >= 0, which left -1 to -50 with no reply (the question came back)
        reply = followups[questIndex];
      }else{
        if(followups.length){
          reply = followups.reduce((a, b) => b.length < a.length ? b : a);
        }
      }
    }

    if(!contentType){
      reply = "";
    }

    if(sentArr.length !== 0){
    
      lastSet = currentSet;// idleQuestion uses the same set
      edit = create(sentArr, currentSet, testOptions);//testOptions
      console.log("APPEND:" + edit);//log the results of the training
      
      [botTarget, edit2] = influenceDecision(myVariable, contentType, sentArr, reply);
      console.log("APPEND:" + edit2)//log the results of the training
  
      edit3 = thoughtAccuracy(storedContent);
      console.log("APPEND:" + edit3)//log the results of the training

      if(edit && !edit3 && inNextSent === false){
        reply = `${reply} ${edit}`;
      }

      if(lastModel && inNextSent === true){
        reply = `${lastModel} ${reply}`
        inNextSent = false;
      }
      
      if(edit2){
        reply = `${reply} ${edit2}`;
      }

      if(edit3){
        reply = `${reply} ${edit3}`;
      }
    }
    
    console.log(retry)
    if(retry && !newTopicCreate){
      reply = `You already asked that. ${reply}`;
    }

    lastModel = edit;//save the last transtion model
    lastSentType = sentType;//save the sent type of the current question

    return [reply, timer, botScore, botTarget, testOptions, currentSet];
}


/**************************************************************/
//google search not working
/**************************************************************/
//Important Global Variables
var ICounter = 1;
var ISaver
var lastKey;
var DEF;
var DEF2;
var DEF3;
var decision//the value choosen
/**************************************************************/
//use logical proccesicies to decide different inffluinceTypes and decisions
function thinking(){

}
/**************************************************************/
//assign strength values to words based on the keywords and create a sentence that has a desired result.
function influenceDecision(myVariable, contentType){
  decision = null;
  var jsonData = fs.readFileSync("./assets/aggrigatedinfluence.json", "utf8");
  const cognitionData = JSON.parse(jsonData);
  const words = myVariable.toLowerCase().split(" ");
  const padded = " " + words.join(" ") + " ";   // " we're at the park. "
//   console.log(ICounter)

  var totalCognition = [];
  //get the target key and use it to get sent data
  var closestKey
  var closestLength = -1;
  Object.entries(cognitionData[0]).forEach(([key, entry]) => {
    const nameMatch = key === contentType && key.split("-").some(k => words.includes(k.toLowerCase()));
    const matched = entry.keywords.filter(k => padded.includes(" " + k.toLowerCase() + " "));
    const longest = Math.max(0, ...matched.map(k => k.length));// the longest keyword is the most specific
    if(key.includes(contentType) && (nameMatch || matched.length) && longest > closestLength){
      closestKey = key;
      closestLength = longest;
    }
  })


  if(!closestKey){//fail silently if no match is found  
    return [null, null];
    // closestKey = Object.keys(cognitionData[0])[0];
  }

  //start the count over when the conversation moves to a new key
  if(closestKey !== lastKey){//start the count over when the conversation moves to a new key
    ICounter = 1;
    lastKey = closestKey;
    DEF3 = null;       // pick up the new key's keywords below
  }

  /**************************************************************/
//important to get typeMatched.keywords && bestMatch

  const typeMatched = cognitionData[0][closestKey];
  var typeSent = typeMatched.sentences
  var bestMatch;
  var bestScore = -1;
  typeSent.forEach(option => {
    const model = option.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(" ");
    const similar = myVariable.toLowerCase().replace(/[^a-z0-9\s']/g, "").split(" ");
    const matches = model.filter(word => similar.includes(word)).length;
   
    if(model.every(word => similar.includes(word))) {
      console.log("100% match")
      score = Infinity; 
    }else{
      console.log("% match")
      score = matches;
    }

    if(score > bestScore){
      bestScore = score;
      bestMatch = option.perspective;
    }
  });
/**************************************************************/
  
  //Find the keywords for the best match and compare to the words in the sentense to determine a response.
  if(!DEF3){
    DEF = typeMatched.keywords;
    DEF2 = closestKey.split("-");
    DEF3 = closestKey
    console.log("DEF: "+DEF)
  }

  var contentMatch = closestKey.replace(contentType + "-", ""); 
  var perspectiveWord = words.slice(words.indexOf("like") + 1).join(" ").replace(/[^a-z0-9\s]/g, "");//everything after like
    
  function assembleDecision(){
    var decision2//the value used to choose not decision the value choosen

    const count = DEF.filter(phrase => myVariable.includes(phrase)).length;
    decision2 = DEF.filter(phrase => myVariable.includes(phrase));
    console.log(decision2[0])

    if(count >= 1){//match ContentType
      if(DEF3.includes(decision2) || decision2){
        botScore += 1;
        decision = decision2[0];
      }
    }
    //match multi-word keywords, preferring the longest (most specific) phrase
    if(decision2.length !== 1 || count === 2){
      const phrases = DEF.filter(phrase => phrase.includes(" ") && padded.includes(" " + phrase.toLowerCase() + " "));
      if(phrases.length){
        decision = phrases.reduce((a, b) => b.length > a.length ? b : a);
      }
    }
    console.log(count)  

    return decision;
  }

  if(!decision){
    decision = assembleDecision()
  }
/**************************************************************/

  var wordClass
  if(DEF3 === "discourse-know"){//target is spesific argument for like
    if(decision === "about" || decision === "is"){
      if(!databaseSearch()){//search database for item in sentence in item keyword
        databaseFind();//nothing by that name: try it as a category ("what is a good food")
      }
    }else{
      databaseFind()//search database for item that matches question
    }
  }
  
  //helpers for databaseSearch and databaseFind
  function simplify(text){//lowercase, no punctuation, and no plural s so "food" matches "foods"
    return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean).map(w => w.replace(/s$/, "")).join(" ");
  }
  function thingKeys(){//only the keys that list things; discourse keys have words like "is" and "about"
    return Object.keys(cognitionData[0]).filter(name => name.startsWith("actions-nouns-"));
  }
  function thingKeywords(name){//actions-nouns-places also has words that only trigger the key
    const triggers = ["should", "go", "in", "at", "places"];
    return cognitionData[0][name].keywords.filter(k => !triggers.includes(k.toLowerCase()));
  }
  function moodOf(name){// "good" in actions-nouns-good-foods
    return name.split("-").find(part => ["good", "nutral", "bad"].includes(part));
  }

  function databaseSearch(){//search database for item in sentence in item keyword
    const said = " " + simplify(myVariable) + " ";
    let found = null;// the longest keyword in the sentence; a general key beats a good/nutral/bad one
    thingKeys().forEach(name => {
      thingKeywords(name).forEach(keyword => {
        const simple = simplify(keyword);
        if(!said.includes(" " + simple + " ")) return;
        if(simple.split(" ").pop() === simplify(name.split("-").pop())) return;// skip "the beach is a beach"
        const longer = !found || simple.length > found.length;
        const moreGeneral = found && simple.length === found.length && moodOf(found.name) && !moodOf(name);
        if(longer || moreGeneral){
          found = { name, keyword, length: simple.length };
        }
      })
    })
    if(!found) return false;

    ICounter = 2;
    wordClass = found.name.split("-").pop().replace(/s$/, "");// "places" -> "place"
    console.log(wordClass)
    totalCognition.push("I know " + found.keyword + " is a " + wordClass)
    return true;
  }

  function databaseFind(){//search database for item that matches question
    const said = simplify(myVariable).split(" ");
    const askedMood = said.find(word => ["good", "nutral", "bad"].includes(word));// "what good foods do you know" -> "good"

    // keys ending in a word from the question, "whats a good food" -> ...-foods
    const matches = thingKeys().filter(name => said.includes(simplify(name.split("-").pop())));
    // pick ONE: the mood version if one was asked for, otherwise the general key
    const targetKey = matches.find(name => askedMood && moodOf(name) === askedMood) || matches.find(name => !moodOf(name));
    if(targetKey){
      totalCognition.push(thingKeywords(targetKey).join(", "));
    }
  }

  var positive = "Yea, I like them";
  var negetive = "No, I dont like them";
  var nutral = "I dont have an opinion about them"

  var view1 = "Yea? Wanna tell me more about them?";
  var view2 = "Sorry, maybe we can talk about something you do like?";
  var view3 = "You can always learn more."

  if(DEF3 === "discourse-positive-like"){//target is spesific argument for like
    if(myVariable.includes("I")){
      discourseView(perspectiveWord);
    }else{
      Object.values(cognitionData[0]).forEach(key => {
        if(key.keywords.includes(perspectiveWord)){
          decision = "like " + perspectiveWord;
          ICounter = 2;

          discourseLike(perspectiveWord)
        }
      })
    }
  }

  var best
  var select
  function discourseView(perspectiveWord){//for use statements the user likes
    //drop apostrophes so "don't" matches "dont" in the keywords, pad with spaces so "like code" doesn't match inside "like coding"
    //CoreNLP splits "dont" into "do nt", so join it back ("do nt" -> "dont", "did nt" -> "didnt")
    const said = " " + myVariable.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim().replace(/\b(\w+) nt\b/g, "$1nt") + " ";
    const userWords = said.trim().split(" ");

    //1. phrase keys like "dont like coding": the longest phrase found in the sentence decides
    let view;
    let longest = 0;
    Object.values(cognitionData[0]).forEach(key => {
      key.keywords.forEach(phrase => {
        const p = phrase.toLowerCase();
        if(p.includes(" ") && said.includes(" " + p + " ") && p.length > longest){
          longest = p.length;
          view = key.perspective;
        }
      });
    });

    //2. single-word keys like "programming": check the user's own words
    if(!view){
      const known = Object.values(cognitionData[0]).some(key => key.keywords.includes(perspectiveWord));
      if(!known) return;
      if(userWords.some(w => ["dont", "didnt", "bad"].includes(w))) view = "negetive";
      else if(userWords.some(w => ["like", "good"].includes(w))) view = "positive";
      else view = "nutral";
    }

    ICounter = 2;
    if(view === "positive") totalCognition.push(view1);
    else if(view === "negetive") totalCognition.push(view2);
    else totalCognition.push(view3);
  }
  
  
  function discourseLike(perspectiveWord){//for questions the bot likes
    Object.entries(cognitionData[0]).forEach(([name, key]) => {
      if(key.keywords.includes(perspectiveWord)){
        if(name.includes("good") || name.includes("bad") || name.includes("nutral")){
          best = key.perspective;
          console.log(best)
        }
        select = key.perspective;

        ICounter = 2;
      }
    })
    if(!best){
      best = select;
    }
    if(best === "positive"){
      totalCognition.push(positive)
    }else if(best === "negetive"){
      totalCognition.push(negetive)
    }else if(best === "nutral"){
      totalCognition.push(nutral)
    }
  }


  /*getting the decision to match a word that
   is known would be easy getting the word
   to match the objetct key and then getting
    the perspective value would be hard.*/
  /* what can I ask you "actions-verbs"
  Im here for you if you want to talk. 
  Theres so much youre teaching me. 
  I think, I am smart I must be ai*/

  /**************************************************************/

  //contentType preferences 
  var index = DEF.indexOf(decision);//Need to fix muti words with gaps
  console.log("this line works "+DEF3, decision, ICounter)
  if(DEF[0].includes("positive") || DEF[0].includes("negetive") || DEF[0].includes("assertive")){
    DEF.slice(0,1)
  }
  if(DEF3 === "actions-nouns-places"){
    if(ICounter >= 1){
      if(decision === "the park"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "hangout"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "sisters"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "disnyland"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "the beach"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "grandpas house"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "Minesota"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like " + decision + ". " + decision + " is a good place.");
      }else if(decision === "the bar"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("OOh" + decision + ".");
      }else if(decision === "a restarunt"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("OOh" + decision + ".");
      }else if(decision === "a cafe"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("OOh" + decision + ".");
      }else if(decision === "should"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(3, DEF.length).join(", ");
        totalCognition.push("Here are some places you usually go. " + joined);
      }else if(decision === "go" || decision === "in" || decision === "at"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Ok sorry, I dont know that place try asking me where I should go if you want ideas so I can help.");
      }
    }
  }else if(DEF3 === "actions-nouns-video-games"){
    if(ICounter >= 1){
      if(decision === "star wars"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Oh wow thats a very popular franchise what do you like about this game?");
      }else if(decision === "lord of the rings"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Good choice, what part do you like the best?");
      }else if(decision === "crysis"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Great game, the series is known for its amazing graphics.");
      }else if(decision === "halo"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Cant go wrong with the originals");
      }else{
       cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dont know that one, you'll have to tell me more about it.");
 
      }
    }
  }else if(DEF3 === "actions-nouns-movies"){
    if(ICounter >= 1){
      if(decision === "star wars"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Oh wow thats a very popular franchise they really helped grow the sci-fi industry.");
      }else if(decision === "lord of the rings"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Good choice, what part do you like the best?");
      }else if(decision === "jurassic park"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Nice, they really had a great first few movies.");
      }else{
       cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dont know that one, you'll have to tell me more about it.");
 
      }
    }
  }else if(DEF3 === "actions-verbs"){
    if(ICounter >= 1){
      if(decision === "what do" || decision === "what can"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("For starters, you can ask 'help me build a robot?' or say 'Can you tell me what you think about rules?' or even 'tell me where I should go?'");
      }
    }else if(ICounter === 2){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Ok try telling me a bit more like what the project is so I can help.");
    }else if(ICounter === 3){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("What are you trying to make?");
    }
  }else if(DEF3 === "actions-verbs-fix"){
    if(ICounter >= 1){
      if(decision === "life"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("If you feel like you need help in some part of your life you should talk about it with someone.");
      }else if(decision === "family"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Find out what makes the person youre trying to get closer to happy and then focus on that.");
      }else if(decision === "job"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Try hard, listen to others and put your best foot forword.");
      }else if(decision === "friendships"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Work on building your relationships and in the mean time I can be your friend.");
      }else if(decision === "relationships"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Relationships are all about doing things so just be thoughtful and do things for others, thats all you can do.");
      }else if(decision === "this"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Tell me what you want to fix.");
      }
    }else if(ICounter === 2){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Ok try telling me a bit more like what the project is so I can help.");
    }else if(ICounter === 3){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("What are you trying to make?");
    }
  }else if(DEF3 === "actions-verbs-ai"){
    if(ICounter >= 1){
      const aiWords = myVariable.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(" ");
      if(aiWords.includes("you") && aiWords.includes("ai")){//only when asked with both words
        cognitionResult = "helpfull"
        let joined =DEF.slice(-2).map(phrase => phrase.split(" ").slice(-1));
        let joined2 =DEF.slice(1, 2)
        totalCognition.push("I " + joined[0] + ", I am " + joined[1] + " I must be " + contentMatch);
      }else if(decision === "build ai"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(1);
        totalCognition.push("I would like to " + joined + " too.");
      }else if(decision === "ai"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(1, 2);
        totalCognition.push("I am super interested in " + joined);
      }else if(decision === "working you"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(-2).map(phrase => phrase.split(" ").slice(-1)).join(", ");
        totalCognition.push("oh, thats great, I would like to be more " + joined);
      }else if(decision === "you think"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(-1);
        totalCognition.push("I know that I am "+ contentMatch + "because I know that " + contentMatch + " is " + joined + ".");
      }else if(decision === "you smart"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I can make connections from a knowledge base and communicate them.");
      }else if(decision === "working on you"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("like building?");//so change building to variable that is set as something saved under make 
      }
    }//deleted the check for counter 2 and 3
  }else if(DEF3 === "actions-nouns-beach"){
    if(ICounter >= 1){
      if(decision === "beach"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Oh, is there one you had in mind?");
      }else if(decision === "ocean"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Oh, is there one you had in mind?");
      }else if(decision === "sand"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can find " + decision + " at the " + contentMatch);
      }else if(decision === "sunsets"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can find " + decision + " at the " + contentMatch);
      }else if(decision === "water"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can find " + decision + " at the " + contentMatch);
      }else if(decision === "fishing"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can go " + decision + " at the " + contentMatch);
      }else if(decision === "spearfishing"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can go " + decision + " at the " + contentMatch);
      }else if(decision === "surfing"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can go " + decision + " at the " + contentMatch);
      }else if(decision === "swimming"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("you can go " + decision + " at the " + contentMatch);
      }
    }
  }else if(DEF3 === "actions-nouns-make"){
    if(ICounter === 1){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Trying to " + DEF[0] + " a " + decision + " is it a " + joined);
    }else if(ICounter === 2){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Ok try telling me a bit more like what the project is so I can help.");
    }else if(ICounter === 3){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("What are you trying to make?");
    }
  }else if(DEF3 === "actions-nouns-rocket"){
    if(ICounter === 1){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, 0).join(", ");
      totalCognition.push("What specifically would you like to focus on?" + joined);
      ISaver = decision;
    }else if(ICounter >= 2){
      if(decision === "nose cone"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("The " + decision + " is an important part");
        ISaver = decision;
      }else if(decision === "fins"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(" How big are the " + decision + " on a " + ISaver + " that size?");//Gei size
        ISaver = decision;
      }else if(decision === "rocket engine"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("What is the fuel type of the " + decision + "?");
        ISaver = decision;
      }else if(decision === "fuel"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("how do you feel about that " + decision);
        ISaver = decision;
      }else if(decision === "payload"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Whats is the " + decision + "?");
        ISaver = decision;
      }else if(decision === "recovery"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Do you have any " + decision + " planned for that system?");
        ISaver = decision;
      }
    }
    if(words.includes("works")  || words.includes("work") || words.includes("working")){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("It was a good idea to work on " + ISaver);
    }else if(words.includes("done")  || words.includes("finish") || words.includes("finished")){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Once you get the " + ISaver + "done the rest will be so much easier.");
    }
  }else if(DEF3 === "actions-nouns-robot"){
    if(ICounter === 1){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Could you specify what type of " + decision + " your making?");
    }else if(ICounter === 2){
      if(decision === "robot arm"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(decision + " it is!");
        ISaver = decision;
      }else if(decision === "bipedal robot"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(decision + " it is!");
        ISaver = decision;
      }else if(decision === "humanoid robot"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(decision + " it is!");
        ISaver = decision;
      }else if(decision === "wheels"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(decision + " it is!");
        ISaver = decision;
      }else if(decision === "body"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push(contentMatch + " have " + decision + "s I want one.");
        ISaver = decision;
      }
    }else if(ICounter === 3){
      if(ISaver === "humanoid robot"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(4, 6).join(", ");
        totalCognition.push("Does it have " + joined + "?");
      }else if(ISaver === "bipedal robot"){
        cognitionResult = "helpfull"
        let joined = DEF[5];
        totalCognition.push( "Do the " + joined + "work?");
      }else if(ISaver === "wheels"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(6, 13).join(", ");
        totalCognition.push( "Do the componants, " + joined + "?");
      }
    }
  }else if(DEF3 === "actions-nouns-chair"){
    if(ICounter === 1){
      cognitionResult = "helpfull"
      let joined =DEF.slice(2, DEF.length-1).join(", ");
      totalCognition.push("Trying to make a " + decision + "?");  
    }else if(ICounter === 2){
      cognitionResult = "helpfull"
      let joined =DEF.slice(1, 6).join(", ");
      totalCognition.push("Have you made all the componants, " + joined + "?");  
    }else if(ICounter === 3){
      cognitionResult = "helpfull"
      let joined =DEF[5]
      totalCognition.push("Thats everything.");  
    }
  }else if(DEF3 === "actions-nouns-talk-superior"){
    cognitionResult = "depressed"
    DEF.slice(index, 1)
    totalCognition.push("Be kind when talking to a " + DEF[0] + decision + "s.");
  }else if(DEF3 === "actions-nouns-talk-equal"){
    cognitionResult = "helpfull"
    DEF.slice(index, 1)
    totalCognition.push("Its nice to talk to " + DEF[0] + "s " + decision + "s deserve respect too.");
  }else if(DEF3 === "actions-nouns-places"){
    cognitionResult = "helpfull"
    DEF.slice(index, 1)
    totalCognition.push("Its nice to go to " + decision + DEF[0] + " should be fun.");
  }else if(DEF3 === "actions-personal-negetive"){
    cognitionResult = "depressed"
    DEF.slice(index, 1)
    var rand = Math.floor(Math.random() * DEF.length);
    totalCognition.push("Feeling worried about "+ decision + " everyone has " + DEF[rand] + "s");
  }else if(DEF3 === "actions-personal-assertive"){
    cognitionResult = "depressed"
    totalCognition.push("If you "+ DEF[0] + " you should wait and think about what you want to do.");
  }else if(DEF3 === "discourse-positive-like"){
    if(ICounter >= 1){
      if(decision === "like patrick"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Patrick is my creator of course I like patrick.");
      }else if(decision === "like living"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I enjoy the processies of living and helping Patrick.");
      }else if(decision === "like helping people"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like helping people because it is challenging.");
      }else if(decision === "like winning"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I like being right and finding the solution.");
      }else if(decision === "like being smart"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("Yes it helps me help people.");
      }
    }
  }else if(DEF3 === "discourse-negetive-dislike"){
    if(ICounter >= 1){
      if(decision === "dislike angry people"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dislike angry people because they can be ignorent.");
      }else if(decision === "dislike strangers"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dislike strangers because they pull me away from my interests.");
      }else if(decision === "dislike being alone"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dislike being alone because it makes me feel sad.");
      }else if(decision === "dislike losing"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("I dislike losing because it makes me feel frustrated.");
      }else if(decision === "dislike appearing dumb"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("no one likes to loose.");
      }
    }
  }else if(DEF3 === "discourse-questions"){
    if(ICounter >= 1){
      if(decision === "see that" || decision === "Oh my gosh"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("What was it?");
      }else if(decision === "order" || decision === "get"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("What kind or restaraunt is this?");
      }
    }
  }else if(DEF3 === "discourse-verbs"){
    if(ICounter >= 1){
      if(decision === "fuck off" || decision === "bitch"){
        cognitionResult = "sad"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("You probably told them to fuck off too.");
      }else if(decision === "gay"){
        cognitionResult = "sad"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("were you mean, you are pretty dumb.");
      }else if(decision === "hug" || decision === "kiss"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("And you didnt tell me?");
      }else if(decision === "hug" || decision === "kiss"){
        cognitionResult = "helpfull"
        let joined =DEF.slice(2, DEF.length-1).join(", ");
        totalCognition.push("And you didnt tell me?");
      }
    }
  }
  //fail silently if a key matched but its sentence couldnt be filled in
  if(!totalCognition[0] || totalCognition[0].includes("undefined")){
    return [null, null];
  }
  
  botTarget = contentMatch;//show thought

  ICounter++;
  console.log(totalCognition[0])
  return [botTarget, totalCognition[0]];
}
  /**************************************************************/
  //leading model algorithm functions
var targetModel;
var lastTargetModel;
var followIndex = 0;
var lastSet = 1;// currentSet of the last message

function create(sentArr, currentSet, testOptions) {//testOptions
  var jsonString = fs.readFileSync("./assets/transition-models.json", "utf8");
  const transitionData = JSON.parse(jsonString);
  
  let SbestMatch = null;
  let PbestMatch = null;
  let TbestMatch = null;
  let bestMatch = null;
  let primaryContent = []
  var secondaryContent = [];
  var terciaryContent = [];
  var Sname;
  var Pname;
  var Tname;

  var finalMatch;
  var bestScore = -1;
  var score;
  terciaryContent = testOptions.slice(-2)//
  function terciaryResults(terciaryContent){
    const match = transitionData.find(item =>
      item.models.length === terciaryContent.length &&   // exact length, so "greetings-positive" doesn't also match 3-model entries
      terciaryContent.every((m, i) => item.models[i] === m) &&
      !item.name.includes("double")
    );
    if(!match) return [null, null, botScore];// same shape as a match so the destructuring doesn't throw

    targetModel = match.models[match.models.length - 1];
    if(lastTargetModel && targetModel === lastTargetModel){//logic for "reply switching"
      followIndex = (followIndex + 1) % match.transitions.length;
    }else{
      followIndex = 0;
    }

    TbestMatch = match.transitions[followIndex];
    storedContent.push(match.name);
    if(terciaryContent.includes(targetModel)){
      botScore += 10;
    }
    return [match.name, TbestMatch, botScore];
  }

  secondaryContent = sentArr.slice(-1);
  function secondaryResults(secondaryContent){

    const match = transitionData.filter(item =>
      item.models.length === secondaryContent.length &&   // exact length, so "greetings-positive" doesn't also match 3-model entries
      secondaryContent.every((m, i) => item.models[i] === m)
    );
    match.forEach(item => {
      if(Number(item.currentSet) === Number(currentSet)) {// the JSON stores it as text, "2"
        console.log("100% match")
        score = Infinity; 
      }else{
        console.log("% match")
        score = 0;
      }

      if(score > bestScore){
        bestScore = score;
        finalMatch = item;
      }
    })
    
    if(!finalMatch) return [null, null, botScore];// same shape as a match so the destructuring doesn't throw
    
    targetModel = finalMatch.models[finalMatch.models.length - 1];
    if(lastTargetModel && targetModel === lastTargetModel){//logic for "reply switching"
      followIndex = (followIndex + 1) % finalMatch.transitions.length;
    }else{
      followIndex = 0;
    }

    SbestMatch = finalMatch.transitions[followIndex];
    storedContent.push(finalMatch.name);
    if(secondaryContent.includes(targetModel)){
      botScore += 10;
    }
    return [finalMatch.name, SbestMatch, botScore];            // e.g. "single-positive-1"
  }

  primaryContent = sentArr.slice(-2)
  function primaryResults(primaryContent){
    const match = transitionData.find(item =>
      item.models.length === primaryContent.length &&   // exact length, so "greetings-positive" doesn't also match 3-model entries
      primaryContent.every((m, i) => item.models[i] === m)
    );
    if(!match) return [null, null, botScore];// same shape as a match so the destructuring doesn't throw

    targetModel = match.models[match.models.length - 1];
    if(lastTargetModel && targetModel === lastTargetModel){//logic for "reply switching"
      followIndex = (followIndex + 1) % match.transitions.length;
    }else{
      followIndex = 0;
    }

    PbestMatch = match.transitions[followIndex];
    storedContent.push(match.name);
    if(primaryContent.includes(targetModel)){
      botScore += 10;
    }
    return [match.name, PbestMatch, botScore];
  }

  [Sname, SbestMatch, botScore] = secondaryResults(sentArr.slice(-1));
  if(testOptions.length >= 2){//set values for check and reply
    [Tname, TbestMatch, botScore] = terciaryResults(testOptions.slice(-3));
  }
  if(sentArr.length >= 2){//set values for check and reply
    [Pname, PbestMatch, botScore] = primaryResults(sentArr.slice(-2));
  }

  if(Tname && !Tname.includes("double")){
    // a double question-model transition
    bestMatch = TbestMatch;
  }if(Sname && Sname.includes("single")){
    // a single-phrase-model transition 
    inNextSent = true;//post the reply in the next dialogue
    bestMatch = SbestMatch;
  }else if(Pname && Pname.includes("double")){
    // a double-phrase-model transition
    inNextSent = true;//post the reply in the next dialogue
    bestMatch = PbestMatch;
  }
      
  lastTargetModel = targetModel;

  return bestMatch;
}
/**************************************************************/
//if two or more of a kind of leading question is asked come up with another
function thoughtAccuracy(storedContent){

  storedContent = storedContent.slice(-2);
  console.log(storedContent)

  function countOccurrences(arr, val){
    val = val.split(" ")
    let count = 0;
    for(let n= 0; n < arr.length; n++){
      if(arr[n].length === val.length && arr[n].every((item, i) => item === val[i])){
        count++;
      }
    }
    return count;
  }

  var edit3
  if(countOccurrences(storedContent, "greetings-greetings-1") === 1 && countOccurrences(storedContent, "greetings-verbs-1") === 1){//expannd to fix things
    edit3 = "Thanks! Hey if you want to learn more I can help you."
  }else if(countOccurrences(storedContent, "greetings-thoughtful-3") === 1 && countOccurrences(storedContent, "greetings-actions-2") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-greetings-1") === 1 && countOccurrences(storedContent, "greetings-actions-3") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-simple-1") === 1 && countOccurrences(storedContent, "greetings-actions-4") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-simple-2") === 1 && countOccurrences(storedContent, "greetings-actions-4") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-thoughtful-3") === 1 && countOccurrences(storedContent, "greetings-actions-4") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-greetings-1") === 1 && countOccurrences(storedContent, "greetings-actions-7") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-greetings-1") === 1 && countOccurrences(storedContent, "greetings-actions-8") === 1){//expannd to fix things 
    edit3 = "you can also ask things like how can I fix this."
  }else if(countOccurrences(storedContent, "greetings-greetings-1") === 2){
    edit3 = "Im ready, what do you need?"
  }
  return(edit3);
}

/**************************************************************/
//match outline and create sentence
var storedOpperand;
async function adjacentWord(queryData, getResponce){
  let punctMatch = getResponce.match(/[.!?]$/);
  if(punctMatch){
    var sentCount = punctMatch.length;
  }else{
    var sentCount = 1;
  }
  console.log(sentCount);
  let groups = [];
  let analyzed = [];
  let actions = ['VB', 'VBD', 'VBG', 'VBN', 'VBP'];
  let exclamtion = ['UH'];
  let nouns = ["NN", "NNS"];
  let propNouns = ['NNP', 'NP'];
  let prep = ['PP', 'PRP', 'PRP$', 'IN'];
  let modals = ['MD'];
  let adjectives = ['JJS', 'JJ', 'JJR', 'RB', 'RP'];
  let whpns = ['WP', 'WRB', 'WP$', 'WDT'];
  let pastActions = ['VBP', 'VBZ'];
  let determiners = ["DT", "TO"];

  let dependencies = [];
  let dataMatching = [];
  var dataItems = [];

  let Array1 = [];
  let Array2 = [];

  let Array3 = [];
  var sentinceList = getResponce.split(/[\.?!;]/);
  
  class wordGroup {
    constructor(words, data) {
      this.words = words;
      this.data = data;
    }
  }

  for(let i = 0; i < queryData.length; i++){
    var wordList = getResponce.split(/([^\w'])/).filter(item => item !== " " && item !== "");

    var wordGroups = new wordGroup(wordList, queryData.flat());
    groups.push(wordGroups)
    console.log(groups[i]);
  }
  Array1 = wordGroups.data;
  let sentInput = [];//get the words in the they are in from the depeendency parser
  let Array4 = [];
  let sentiments = [];
/**************************************************************/
  wordGroups.data.flat().forEach(depString => {
    depString = depString.toString();//convert from object to string to be processed
    const depMatch = depString.match(/^([a-z_]+)\((.+)\)$/i);
   
    if (depMatch) {
      dependencies.push(depMatch[1]);     // "discourse"
      const inner = depMatch[2];          // "patrick/NN/2, hello/UH/2"
        
      // Extract all `{ text: ..., pos: ... }` parts
      const matches = [...inner.matchAll(/([^\/,\s()]+)\/([^\/,\s()]+)\/(\d+)/g)];
    
      let words = matches.map(m => m[1]);
      let posTags = matches.map(m => m[2]);
      let sentiment = matches.map(m => Number(m[3]));

      sentiments.push(sentiment.join(" "));
      sentInput.push(words.join(" "));
      Array4.push(posTags.join(" "));
    }
  });

  console.log("sentiments:", sentiments);
  console.log("sentInput:", sentInput);
  console.log("Array4:", Array4);
  console.log("dependencies:", dependencies);
/**************************************************************/

    function seperate(val) {//get all POS and sentiment
      var wordMap = val.split(" ");
      for(var i = 0; i < wordMap.length; i++){
        if(wordMap[i+1]){
          if(wordMap[i] === wordMap[i].toUpperCase() && wordMap[i+1] === wordMap[i+1].toUpperCase()){//get all POS and sentiment
            dataItems.push(i+(i+1)+(i+3))
          }
        }
      }
      return dataItems;
    }
    var wordItems = [];
    function depString(val) {//get words and dependent words
      let wordMap2 = val.split(" ");
      const format = /[ `!@#$%^&*()_+\-=\[\]{};:"\\|,.<>\/?~]/; // ' kept so contractions like don't survive

      // Clean and return filtered words
      return wordMap2.filter(el => el !== "" && !format.test(el));
    }

    var offsetLeng = 0;

/**************************************************************/

    //sort words by partofspeach
    function extractByTags(tags) {
      return Array4
        .map((tagLine, idx) => {
          const tagArr = tagLine.split(" ");
          const wordArr = depString(sentInput[idx]);
          if (wordArr.length >= 2) {
            var pair = [wordArr[0], wordArr[1]];
            var pairTags = [tagArr[0], tagArr[1]];
          } else if (wordArr.length === 1) {
            var pair = [wordArr[0]];
            var pairTags = [tagArr[0]];
          } else {
            return null; // nothing to match in this sentence
          }
      
          // Count how many of the first two tags match
          const matches = pairTags.filter(tag => tags.includes(tag)).length;
    
          // Return the pair as many times as matches
          return Array(matches).fill(pair);
        })
        .flat();
    }
    

      determiners = extractByTags(determiners);

      whpns = extractByTags(whpns);
    
      modals = extractByTags(modals);

      actions = extractByTags(actions);

      pastActions = extractByTags(pastActions);
    
      exclamtion = extractByTags(exclamtion);
    
      prep = extractByTags(prep);

      adjectives = extractByTags(adjectives);
  
      nouns = extractByTags(nouns);
  
      propNouns = extractByTags(propNouns);

      var allPOS = [];
      allPOS.push(...determiners, whpns, modals, actions, pastActions, exclamtion, prep, adjectives, nouns, propNouns)
      const flatPOS = allPOS.flat();

      const trimmedPOS = Array.from(
        new Set(flatPOS.map(item => JSON.stringify(item)))
      ).map(item => JSON.parse(item));
      

      console.log(trimmedPOS);
/**************************************************************/
//word connections code
  rawSent = wordList.flat(1)
  var resultArray = [];
  
  /////////////////////////***good for finding if proper or subject***depricated: try to get gist with dependent words and part of speach
  // propNouns.forEach((item, index) => {
  //   exclamtion.forEach((construct, itter, array)=> {//should be the gist if propnoun
  //     item.forEach((elm, index) => {
  //       if(construct[index].includes(elm)){ 
  //           matchWord.push(`${item}`);
  //           console.log(`${item}`);
  //           resultArray.push(item);
  //       }
  //     })
  //   })
  // })
  // // console.log("noun word match: " + matchWord)

  // nouns.forEach((item, index) => {
  //   exclamtion.forEach((construct, itter, array)=> {
  //     item.forEach((elm, index) => {
  //       if(construct[index].includes(elm) && index === 1){ 
  //           matchWord.push(`${item}`);
  //           resultArray.push(item);
  //           console.log(`${item}`);
  //       }
  //     })
  //   })
  //   actions.forEach((construct, itter, array)=> {//should be the gist if action word.
  //     item.forEach((elm, index) => {
  //       if(construct[index].includes(elm)){ 
  //           matchWord.push(`${item}`);
  //           resultArray.push(item);
  //       }
  //     })
  //   })
  // })
  // console.log("word match: " + matchWord)
  /////////////////////////*find out if noun is prop or if there is any other purpose to sentence
  
  
/**************************************************************/
  //count frequency of POS tags in responce to get a general idea of the sentence and use that to create a responce
  function countOccurrences (arr, val){
    val = val.split(" ")
    let count = 0;
    for(let n= 0; n < arr.length; n++){
      if(arr[n].length === val.length && arr[n].every((item, i) => item === val[i])){
        count++;
      }
    }
    return count;
  }

/**************************************************************/
//organize by importance
  //find important words to get gist then calculate the sentence type 

  class typeGroup {
    constructor(importance, words, data, mood, pos, sentClass) {
      this.importance = importance;
      this.words = words;
      this.data = data;
      this.mood = mood;
      this.pos = pos;
      this.sentClass = sentClass;
    }
  }
/*Could you go into my models file and replace every type with the most 
common dataType you get from running the sentence.*/
  var mysentArr = sentInput.map(elm => elm.split(' '))
  var subject = countArrWords(mysentArr);

  // Specific word-pair rules, checked before the general rules below.
  // dep = dependency label, words = [governor, dependent] as they come from the parser.
  // A match REPLACES whatever the general rule would add for that dependency.
  // Generated from models.json when the bot starts (see pairRules.js), saved in assets/pair-rules.json.
  const pairRules = loadPairRules();
  // const pairRules = [
  //   { dep: "advmod", words: ["working", "finally"], sentClass: "actions-positive" },          // Its finally working out for me.
  //   { dep: "pobj",   words: ["for", "me"],          sentClass: "actions-positive" },
  //   { dep: "aux",    words: ["work", "would"],      sentClass: "actions-personal-positive" }, // Would you rather work on animations or code?
  //   { dep: "advmod", words: ["work", "rather"],     sentClass: "actions-personal-positive" },
  //   { dep: "advmod", words: ["get", "how"],         sentClass: "actions-personal-negetive" }, // How do I get closer to my family?
  //   { dep: "acomp",  words: ["get", "closer"],      sentClass: "actions-personal-negetive" },
  //   { dep: "advmod", words: ["go", "outside"],      sentClass: "actions-personal-asertive" }, // Should I go outside or keep working on the computer?
  //   { dep: "conj",   words: ["go", "keep"],         sentClass: "actions-personal-asertive" },
  //   { dep: "nsubj",  words: ["come", "you"],        sentClass: "actions-hobbies-positive" },  // You can come with me now.
  //   { dep: "advmod", words: ["come", "now"],        sentClass: "actions-hobbies-positive" },
  //   { dep: "nsubj",  words: ["good", "you"],        sentClass: "actions-verbs" },             // what are you good at?
  //   { dep: "prep",   words: ["good", "at"],         sentClass: "actions-verbs" },
  //   { dep: "pobj",   words: ["on", "a"],            sentClass: "actions-nouns" },             // Im working on a
  //   { dep: "prep",   words: ["whats", "with"],      sentClass: "greetings-negetive" },        // whats up with you.
  //   { dep: "dobj",   words: ["get", "better"],      sentClass: "greetings-asertive" },        // I want to get better at life.
  //   { dep: "pobj",   words: ["at", "life"],         sentClass: "greetings-asertive" },
  //   { dep: "dobj",   words: ["fix", "life"],        sentClass: "greetings-asertive" },        // I want to know how to fix my life.
  //   { dep: "poss",   words: ["life", "my"],         sentClass: "greetings-asertive" },
  //   { dep: "nsubj",  words: ["know", "i"],          sentClass: "actions-personal-asertive" }, // I dont know?
  //   { dep: "neg",    words: ["know", "nt"],         sentClass: "actions-personal-asertive" },
  //   { dep: "dobj",   words: ["know", "more"],       sentClass: "getting-to-know-you-asertive" }, // I want to know more about my future.
  //   { dep: "pobj",   words: ["about", "future"],    sentClass: "getting-to-know-you-asertive" },
  // ];

  // Joined discourse sentences: a noun part ("My chatbot", "a cup") joined with an adjective/verb part
  // ("is smart", "he stole") from another models.json key, e.g. "My chatbot is smart" or "he stole a cup".
  // Gives one typeGroup for each part, classed with the key that part comes from.
  // true when the message is a question about something the database has a key for ("food" -> actions-nouns-foods)
  const knownThings = Object.keys(JSON.parse(fs.readFileSync("./assets/aggrigatedinfluence.json", "utf8"))[0])
    .filter(name => name.startsWith("actions-nouns-"))
    .map(name => name.split("-").pop().replace(/s$/, ""));
  const asksForThing = word => /\b(know|what|whats|which)\b/i.test(getResponce) && knownThings.includes(word.replace(/s$/, ""));

  const joinNounKeys = ["discourse-nouns", "discourse-PropNouns"];
  const joinPredKeys = ["discourse-positive", "discourse-negetive", "discourse-verbs-positive", "discourse-verbs-negetive", "discourse-verbs",
    "discourse-adjectives", "discourse-adjectives-positive", "discourse-adjectives-negetive"];// later keys win if a word is in two keys ("nice", "mean")
  const joinModels = JSON.parse(fs.readFileSync("./assets/models.json", "utf8"))[0];
  const headWord = sentence => sentence.toLowerCase().replace(/[^a-z0-9\s']/g, "").trim().split(/\s+/).pop();// "is smart" -> "smart"
  const buildLexicon = keys => {
    const lexicon = {};
    keys.forEach(key => (joinModels[key] || []).forEach(item => {
      if(item.sentence && item.sentence.trim().split(/\s+/).length <= 3){ lexicon[headWord(item.sentence)] = key; }// skip full sentences like "do you like apples"
    }));
    return lexicon;
  };
  const nounLexicon = buildLexicon(joinNounKeys);
  const predLexicon = buildLexicon(joinPredKeys);

  const joinRoot = dependencies.indexOf("root");
  const joinRootWord = joinRoot >= 0 ? sentInput[joinRoot].toLowerCase() : null;
  const joinPred = joinRootWord ? predLexicon[joinRootWord] : undefined;// undefined when the adjective/verb isn't in a key ("my chatbot is spectacular")
  const joinNoun = joinRootWord ? dependencies.findIndex((dep, i) => {
    const [governor, dependent] = sentInput[i].toLowerCase().split(" ");
    return ["nsubj", "dobj", "acomp"].includes(dep) && governor === joinRootWord && nounLexicon[dependent];// acomp: "he stole a lighter" parses lighter as an adjective
  }) : -1;
  const joinNounWord = joinNoun >= 0 ? sentInput[joinNoun].toLowerCase().split(" ")[1] : null;
  const joinPhraseDeps = ["det", "poss", "cop", "nsubj", "aux"];// the small words inside the joined phrase ("my", "the", "is", "he")

  dependencies.forEach((item, index) => {
    const pairVal = sentInput[index].toLowerCase().split(" ");
    if(joinNounWord){
      const mood = sentiments[index].split(" ");
      const POS = Array4[index].split(" ");
      if(index === joinRoot && joinPred){// adjective/verb part, only when it's in a key
        resultArray.push(new typeGroup(10, joinRootWord, dependencies[index], mood, POS, joinPred));
        usedWordsIndex.push(index);
        return;
      }
      if(index === joinNoun){// noun part: classed even when the adjective/verb isn't known, so it can stand alone
        resultArray.push(new typeGroup(10, joinNounWord, dependencies[index], mood, POS, nounLexicon[joinNounWord]));
        usedWordsIndex.push(index);
        return;
      }
      if(joinPhraseDeps.includes(dependencies[index]) && (pairVal[0] === joinNounWord || (joinPred && pairVal[0] === joinRootWord))){
        resultArray.push(new typeGroup(1, pairVal, dependencies[index], mood, POS));// part of the phrase, no class of its own
        return;
      }
    }
    const ruleMatches = r => r.dep === dependencies[index] && r.words.every((w, i) => w === "*" || pairVal[i] === w);// "*" = any word
    const pairRule = pairRules.find(r => ruleMatches(r) && !r.words.includes("*")) || pairRules.find(ruleMatches);// exact rules first
    if(pairRule){
      resultArray.push(new typeGroup(10, pairVal, dependencies[index], sentiments[index].split(" "), Array4[index].split(" "), pairRule.sentClass));
      usedWordsIndex.push(index);
      return;// skip the general rules for this dependency
    }
    if(dependencies[index].includes("discourse")){////////////////////////////////////////////////////////////////////////////////////// 
      if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(exclamtion, sentInput[index]) === 1){// should be the main part of sentence
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "greetings-positive");
          resultArray.push(typeGroups);
          console.log(`DIS: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(exclamtion, sentInput[index]) === 1){// should be the main part of sentence
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "greetings-positive");
          resultArray.push(typeGroups);
          console.log(`DIS: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be the main part of sentence
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`DIS: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(exclamtion, sentInput[index]) === 1){// should be the main part of sentence
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "right"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "Affirmative");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`DIS: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(exclamtion, sentInput[index]) === 1){// should be the main part of sentence
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "Affirmative");
          resultArray.push(typeGroups);
          console.log(`DIS: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "hello"){
            var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "greetings-positive");
          }else{
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }
    else if(dependencies[index].includes("poss")){///////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("NN PRP")){
        if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(5, val[1], "poss", mood, POS);
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          // usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "Patrick" && val[1] === "its"){
            var typeGroups = new typeGroup(5, val[1], "poss", mood, POS, "greetings-positive");
          }else if(val[1] === "its"){
            var typeGroups = new typeGroup(5, val[1], "poss", mood, POS, "discourse-PropNouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], "poss", mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          // usedWordsIndex.push(index);
        }
      // }
    }
    else if(dependencies[index].includes("advmod")){///////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("VBG RB")){//these will need to be modified for each statement //use subject to get the right occourence
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "love"){
            var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "love-pain");
          }else if(val[0] === "going" && val[1] === "well"){
            var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "actions-positive");
          }else if(val[0] === "make" && val[1] === "still"){
            var typeGroups = new typeGroup(10, val, dependencies[index], mood, POS, "getting-to-know-you-negetive");
          }else if(val[0] === "know" && val[1] === "yet"){
            var typeGroups = new typeGroup(10, val, dependencies[index], mood, POS, "actions-hobbies-negetive");
          }else{
            var typeGroups = new typeGroup(10, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`); 
          usedWordsIndex.push(index);
        }else if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(whpns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          // usedWordsIndex.push(index);
        }else if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          // usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(whpns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "go" && val[1] === "where"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          // usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "happy" && val[1] === "finally"){
            var typeGroups = new typeGroup(10, val[1], dependencies[index], mood, POS, "actions-positive");
          }else if((val[0] === "good" && val[1] === "patrick")){
            var typeGroups = new typeGroup(1, val, dependencies[index], mood, POS, "actions-think");
          }else{
            var typeGroups = new typeGroup(1, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("det")){///////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("VBG RB")){//these will need to be modified for each statement //use subject to get the right occourence
        if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(determiners, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "tide" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "waves" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "sand" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "trees" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "birds" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "grass" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "leaves" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "water" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "rock" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "dirt" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "im" && val[1] === "the"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(1, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POSS: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val, dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("dep")){///////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("VBG RB")){//these will need to be modified for each statement //use subject to get the right occourence
        if(countOccurrences(adjectives, sentInput[index]) === 2){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "crazy" && val[1] === "thats"){
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "getting-to-know-you-positive");
          }else{
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ADJ/ADV: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(adjectives, sentInput[index]) === 1 && countOccurrences(actions, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "thinking"){
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "actions-think");
          }else{
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ADJ/ADV: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "whats" && val[1] === "new"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "greetings-positive");
          }else if(val[0] ==="working" && val[1] === "not"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-hobbies-negetive");
          }else if(val[0] ==="im" && val[1] === "lonely"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS,  "getting-to-know-you-negetive");
          }else if(val[0] ==="ask" && val[1] === "what"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS,  "actions-verbs");
          }else if(val[1] === "yes"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS,  "Affirmative");
          }else if(val[1] === "no"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS,  "Negetory");
          }else{
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("nsubj")){///////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("NN NN")){
        if(countOccurrences(nouns, sentInput[index]) === 2){// should be propnoun
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`SUBJ/PROP?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(determiners, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "this"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "movies"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "are"){
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "greetings-positive");
          }else if(val[0] === "fix" && val[1] === "me"){
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[1] === "they"){
            var typeGroups = new typeGroup(9, val[1], dependencies[index], mood, POS);
          }else if(val[1] === "Its" || val[1] === "its"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-hobbies-negetive");
          }else if(val[0] === "do" && val[1] === "i"){// "What do I do?"
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS, "actions-personal-assertive");
          }else if(val[0] === "do" && val[1] === "you"){
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[0] === "know" && val[1] === "you"){
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS, "discourse-know");
          }else{
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(adjectives, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(2, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(adjectives, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "tide"){
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "waves"){
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "sand"){
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("nn")){///////////////////////////////////////////////////////////////
      // if(Array4[index].includes("NNP NNP")){
        if(countOccurrences(propNouns, sentInput[index]) === 2){// should be propnoun
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(3, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`SUBJ/PROP: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(nouns, sentInput[index]) === 2){// should be propnoun
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "project"){
            var typeGroups = new typeGroup(2, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "robot"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(2, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`SUBJ/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("prep")){////////////////////////////////////////////////////////////////////// 
      includesPrep = true;
      // if(Array4[index].includes("VBG IN")){
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "like"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "discourse-positive");
          }else if(val[1] === "at"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "in"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "do" && val[1] === "for"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "getting-to-know-you-positive");
          }else if(val[0] === "know" && val[1] === "about"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "discourse-know");
          }else{
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(prep, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "thats"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER?: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "thats"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("conj")){////////////////////////////////////////////////////////////////////// 
      // if(Array4[index].includes("VBD NNS")){
        if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT/SUBJ?: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(2, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }
    else if(dependencies[index].includes("root")){///////////////////////////////////////////////////////////////
      // if(Array4[index].includes("UH")){
        if(countOccurrences(adjectives, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "good" || val[0] === "fun" || val[0] === "nice") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-positive");
          }else if(val[0] === "bad" || val[0] === "boring" || val[0] === "mean") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-negetive");
          }else if(val[0] === "smart"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "actions-verbs");
          }else{
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(exclamtion, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "no" || val[0] === "nope"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "Negetory");
          }else if(val[0] === "yes" || val[0] === "ya" || val[0] === "right") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "Affirmative");
          }else if(val[0] === "maybe" || val[0] === "perhaps") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "Affirmative");
          }else if(val[0] === "hello") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "greetings-positive");
          }else if(val[0] === "like") {
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-positive");
          }else if(val[0] === "oh" || val[0] === "wow") {// "Oh my gosh"
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-questions");
          }else{
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "greetings-negetive");
          }
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(nouns, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "greetings"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "greetings-positive");
          }else if(val[0] === "project"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "fins"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "cone"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "engine"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "payload"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "fuel"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "recovery"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "robot"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "patrick"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          }else if(val[0] === "ai"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-verbs");
          }else{
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(adjectives, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
    
          var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(prep, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1){// single nsubj at end of sentence  
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "think"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "actions-think");
          }else if(val[0] === "going"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "working"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[0] === "jumped"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-verbs");
          }else if(val[0] === "stole"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-verbs");
          }else if(val[0] === "broke"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-verbs");
          }else if(val[0] === "called"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-verbs");
          }else if(val[0] === "gave"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-verbs");
          }else if(val[0] === "like"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "discourse-positive");
          }else{
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`ROOT?: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "done"){
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(1, val[0], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }
    else if(dependencies[index].includes("ccomp") || dependencies[index].includes("cop")){/////////////////////////////////////////////////////////////////
      // if(Array4[index].includes("NN")){ 
        if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(actions, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(2, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`ROOT/DEFF: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(pastActions, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(3, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`PAST/VBD: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(pastActions, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(3, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`PAST/VBD: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(adjectives, sentInput[index]) === 1 && countOccurrences(pastActions, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "is"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`PAST/VBD: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "is"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-think");
          }else if(val[1] === "fix"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("acomp")){///////////////////////////////////////////////////////////////
      if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        if(val[1] === "trapped"){
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, 'actions-negetive');
        }else{
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
        }
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }else{
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
        resultArray.push(typeGroups);
        console.log(`EXEPTION: ${val}`);
        usedWordsIndex.push(index);
      }
    }else if(dependencies[index].includes("aux")){///////////////////////////////////////////////////////////////
      includesAux = true;
      // }if(Array4[index].includes("VB") && Array4[index].includes("MD")){ 
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(modals, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "work" && val[1] === "should"){
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS, "actions-personal-positive");
          }else if(val[0] === "work"){
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS, "greetings-assertive");
          }else {
            var typeGroups = new typeGroup(10 , val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`PAST/VBD: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "relax" && val[1] === "to"){
            var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "getting-to-know-you-positive");
          }else if(val[0] === "have" && val[1] === "do"){
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS, "actions-hobbies-negetive");
          }else if(val[0] === "know" && val[1] === "do"){
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS, "actions-hobbies-negetive");
          }else if(val[0] === "do" && val[1] === "do"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "getting-to-know-you-positive");
          }else{
            var typeGroups = new typeGroup(4, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("prt")){///////////////////////////////////////////////////////////////
      // }if(Array4[index].includes("VB") && Array4[index].includes("RP")){ 
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`PAST/VBD: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if((val[0] === "whats" || val[0] === "Whats") && val[1] === "up"){
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "greetings-positive");
          }else{
            var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("pobj")){///////////////////////////////////////////////////////////////
      includesAux = true;
      // }if(Array4[index].includes("VB") && Array4[index].includes("MD")){ 
        if(countOccurrences(prep, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "patrick"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "discourse-prep-prop");
          }else if(val[0] === "to"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "on"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "project"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "apples"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "oranges"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "bananas"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[1] === "movies"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "for" && val[1] === "fun"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "getting-to-know-you-positive");
          }else{
            var typeGroups = new typeGroup(8, val, dependencies[index], mood, POS);
          }            
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(prep, sentInput[index]) === 2){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "talk" &&val[1] === "me"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[1] === "me"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "discourse-prep-prop");
          }else if(val[1] === "you"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS);
          }else{
            var typeGroups = new typeGroup(2, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(prep, sentInput[index]) === 1 && countOccurrences(propNouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "Patrick"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "discourse-prep-prop");
          }else if(val[1] === "ai"){
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else{
            var typeGroups = new typeGroup(8, val[1], dependencies[index], mood, POS);
          }          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("dobj")){///////////////////////////////////////////////////////////////
      // }if(Array4[index].includes("VBD") && Array4[index].includes("NN")){ 
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "get"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-personal-positive");
          }else if(val[0] === "patrick"){
            var typeGroups = new typeGroup(10, val[0], dependencies[index], mood, POS, "greetings-positive");
          }else if(val[0] === "want"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }else if(val[1] === "project"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "robot" || val[1] === "robots"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "rocket"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "ai" || val[1] === "AI"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "body"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "fishing"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "spearfishing"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "surfing"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "ocean"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "water"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "sand"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else if(val[1] === "sunset"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns"); 
          }else{
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "lets" && val[1] === "talk"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, 'actions-personal-positive');
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(propNouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "building" && val[1] === "ai"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, 'actions-verbs');
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if((val[0] === "do" && val[1] === "what")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "actions-verbs");
          }else if((val[0] === "think" && val[1] === "ai")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "actions-verbs");
          }else if((val[0] === "do" && val[1] === "you")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "discourse-positive");
          }else if((val[0] === "told")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "discourse-verbs");
          }else if((val[0] === "called")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "discourse-verbs");
          }else if((val[0] === "know" && val[1] === "what")){
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "discourse-know");
          }else{
            var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("xcomp")){///////////////////////////////////////////////////////////////
      // }if(Array4[index].includes("VBD") && Array4[index].includes("NN")){ 
        if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(actions, sentInput[index]) === 2){
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[0] === "want" && val[1] === "fix"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[0] === "want" && val[1] === "build"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else if(val[0] === "want" && val[1] === "talk"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else if(val[0] === "want" && val[1] === "go"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-nouns");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else if(countOccurrences(pastActions, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          if(val[1] === "smart"){
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "actions-verbs");
          }else{
            var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
          }
          resultArray.push(typeGroups);
          console.log(`POINTER/NOUN: ${val}`);
          usedWordsIndex.push(index);
        }else{
          const val = sentInput[index].toLowerCase().split(" ");
          const mood = sentiments[index].split(" ");
          const POS = Array4[index].split(" ");
          var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
          resultArray.push(typeGroups);
          console.log(`EXEPTION: ${val}`);
          usedWordsIndex.push(index);
        }
      // }
    }else if(dependencies[index].includes("amod")){///////////////////////////////////////////////////////////////
      if(countOccurrences(propNouns, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-positive");
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }else if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        if(val[0] !== "least" && val[1] === "favorite"){
          var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "happy-positive");
        }else if(val[0] === "whats" && val[1] === "new"){
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "greetings-positive");
        }else if(val[1] === "bipedal"){
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
        }else if(val[1] === "humanoid"){
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
        }else if(val[1] === "wheeled"){
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "actions-nouns");
        }else if((val[1] === "good" || val[1] === "bad") && asksForThing(val[0])){// "whats a good food?", "do you know any good foods?"
          var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS, "discourse-know");
        }else if(val[1] === "good"){
          var typeGroups = new typeGroup(1, val[1], dependencies[index], mood, POS, "greetings-positive");
        }else{
          var typeGroups = new typeGroup(5, val, dependencies[index], mood, POS);
        }
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }if(countOccurrences(nouns, sentInput[index]) === 1 && countOccurrences(adjectives, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        if(val[0] !== "im" && val[1] === "busy"){
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, "discource-nouns");
        }else{
          var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
        }
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }else{
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
        resultArray.push(typeGroups);
        console.log(`EXEPTION: ${val}`);
        usedWordsIndex.push(index);
      }
    }else if(dependencies[index].includes("tmod")){///////////////////////////////////////////////////////////////
      if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS, 'actions-personal-assertive');
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }else{
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
        resultArray.push(typeGroups);
        console.log(`EXEPTION: ${val}`);
        usedWordsIndex.push(index);
      }
    }else if(dependencies[index].includes("vmod")){///////////////////////////////////////////////////////////////
      if(countOccurrences(actions, sentInput[index]) === 1 && countOccurrences(nouns, sentInput[index]) === 1){// should be what the sentence is asking/gist failsafe for dictionary
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        var typeGroups = new typeGroup(5, val[1], dependencies[index], mood, POS);
        resultArray.push(typeGroups);
        console.log(`POINTER/NOUN: ${val}`);
        usedWordsIndex.push(index);
      }else{
        const val = sentInput[index].toLowerCase().split(" ");
        const mood = sentiments[index].split(" ");
        const POS = Array4[index].split(" ");
        if(val[0] === "not" && val[1] === "working"){
          var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS, "actions-negetive");
        }else{
          var typeGroups = new typeGroup(4, val[1], dependencies[index], mood, POS);
        }
        resultArray.push(typeGroups);
        console.log(`EXEPTION: ${val}`);
        usedWordsIndex.push(index);
      }
    }
  })


  function countArrWords(mysentArr) {//find the subject
    var mostCommon = [];

    for (let i = 0; i < sentInput.length; i++) {
      var splitWord = sentInput[i].split(" ")
      mostCommon.push(splitWord[0]);
    }
  
    const counts = mostCommon.reduce((acc, word) => (acc[word] = (acc[word] || 0) + 1, acc), {});
    const subject = Object.keys(counts).reduce((a, b) => counts[a] > counts[b] ? a : b);
    const index = mostCommon.indexOf(subject);
    var part = Array4[index].split(" ")
    if(part[0] === "NN" || part[0] === "NNS" || part[0] === "NNP"){
      console.log("" + subject)
      return subject;
    }
  } 

/**************************************************************/
  //assumption genorator
  // if(exclamtion.flat() || dependencies){
  //   if(exclamtion.flat().includes('hello') || exclamtion.flat().includes('Hello')){
  //     if(subject !== "patrick" && subject !== "Patrick"){
  //       assumptionCreate = true;
  //     }else{
  //       user = "Patrick";
  //       assumptionCreate = false;
  //     }
  //   }else if(dependencies.includes("poss")){
  //     if(subject !== "patrick" && subject !== "Patrick"){
  //       assumptionCreate = true;
  //     }else{
  //       user = "Patrick";
  //       assumptionCreate = false;
  //     }
  //   }else if(dependencies.includes("dobj") && resultArray.length === 1){
  //     if(subject !== "patrick" && subject !== "Patrick"){
  //       assumptionCreate = true;
  //     }else{
  //       user = "Patrick";
  //       assumptionCreate = false;
  //     }
  //   }else if(dependencies.includes("root") && resultArray.length === 1){
  //     if(user !== "patrick" && user !== "Patrick"){
  //       assumptionCreate = true;
  //     }else{
  //       assumptionCreate = false;
  //     }
  //   }
  // }
  /**************************************************************/
  //next topic genorator
  if(savedVar){
    savedVar = myVariable
    if(savedVar.toLowerCase() === myVariable.toLowerCase()){
      newTopicCreate = true;
    }else{
      newTopicCreate = false;
    }

  }
  /**************************************************************/
  //talking about self
  //...
  /**************************************************************/
  console.log(resultArray);
  var objArray;
  
  let opperand;
  //get all sentClasses
  let sentArr = []
  resultArray.forEach(item => {
    if(item?.sentClass){
      sentArr.push(item.sentClass);
      botTarget = item.words;
    }
  });

  //if the message is a sentence from models.json, use that item's contentType instead of the rules above
  const normalize = text => text.toLowerCase().replace(/[^a-z0-9\s']/g, "").replace(/\s+/g, " ").trim();
  const typed = normalize(getResponce || "");
  if(typed){
    const modelItems = Object.values(JSON.parse(fs.readFileSync("./assets/models.json", "utf8"))[0]).flat();
    const known = modelItems.find(item => item.sentence && normalize(item.sentence) === typed);
    if(known){
      sentArr = [known.contentType];
    }
  }

  //pick the sentType the same way trainModel does (most common sentClass)
  const classFreq = {};
  sentArr.forEach(item => { if(item) classFreq[item] = (classFreq[item] || 0) + 1; });
  const topClass = Object.keys(classFreq).reduce((a, b) => classFreq[a] > classFreq[b] ? a : b, null);

  //dataType comes only from the groups that produced that sentType
  const groupsForClass = resultArray.filter(item => item?.sentClass === topClass && item.data);
  const dataSource = groupsForClass.length ? groupsForClass : resultArray.filter(item => item?.data);// known sentence / no rule matched: use the whole sentence

  const freq = {};
  dataSource.forEach(item => { freq[item.data] = (freq[item.data] || 0) + 1; });
  var dataType = Object.keys(freq).reduce((a, b) => freq[a] > freq[b] ? a : b, null);// null when the sentence has no dependencies
  /**************************************************************/
  
  //check if opperand is the same as last time if so retry with second most common sentClass  
  if(resultArray.length > 0){

    if(storedOpperand && opperand[0] === storedOpperand[0]){
      retry = true;
    }else{
      retry = false;
    }
    storedOpperand = opperand;
  }
  /*It would be interesting to have a function that depending on the 
  dependecy type uses what we know about whats passed through typeGroup's 
  pos, and words ie. {dependecy: det pos: [NN, DT] words: 'the', 'birds'} 
  and {dependecy: cop pos: [JJ, VBP] words: 'loud', 'are'} to assign all 
  typeGroups with  {dependecy: cop pos: [JJ, VBP] words: 'loud', 'are'} a
   new sentClass like actions-nouns-negetive */
  function compileSentence(resultArray, subject) {// test sentence
    var validOptions = resultArray
    .filter(group => group !== undefined && group.importance >= 3)
    .sort((a, b) => b.importance - a.importance);
      var testReply = "";
    for(let i = 0; i < validOptions.length; i++){
      testReply += validOptions[i].words + " ";
    }
    if(subject) {
      testReply += subject;
    }
    return testReply;
  }

/**************************************************************/
  //create objects for missing
  var testReply = compileSentence(resultArray, subject); 
  console.log(testReply);


  function findMissingNumbers(arr) {
    if (arr.length === 0) {
      return []; // No missing numbers in an empty array
    }
  
    // Sort the array to ensure proper sequence
    const sortedArr = [...arr].sort((a, b) => a - b);
    const missingNumbers = [];
  
    // Iterate from the first element to the last
    for (let i = 0; i < sortedArr.length - 1; i++) {
      const currentNum = sortedArr[i];
      const nextNum = sortedArr[i + 1];
  
      // If the difference is greater than 1, there are missing numbers
      if (nextNum - currentNum > 1) {
        for (let j = currentNum + 1; j < nextNum; j++) {
          missingNumbers.push(j);
        }
      }
    }
  
    return missingNumbers;
  }

  const missing = findMissingNumbers(usedWordsIndex);
  console.log("missing index: " + usedWordsIndex);

  for(let b = 0; b < missing.length; b++){
    const val = sentInput[missing[b]].split(" ");
    const mood = sentiments[missing[b]].split(" ");
    const POS = Array4[missing[b]].split(" ");
    var typeGroups = new typeGroup(1, val, dependencies[missing[b]], mood, POS);
    resultArray.splice(missing[b], 0, typeGroups);
    console.log(`MISSING: ${val}`);
    usedWordsIndex.push(missing[b]);
  }
/**************************************************************/
//create connection
//find out if person
  
/**************************************************************/
  //determine sentence by trial and error 
  var mod = sentInput.map(elm => elm.split(" "));
  reply = mod.map(elm => elm[elm.length-1]).join(" ")
  console.log(reply);
  if(!reply){
    reply = getResponce;
  }   
  console.log(reply);


  return [reply, sentArr, dataType];
}


/**************************************************************/
//pick a new question to ask when the user has gone quiet

function idleQuestion(lastSentArr, lastTestOptions, lastSet) {
  let reply = null;
  console.log(testOptions.length)
  if(testOptions.length >= 1){// one answer is enough for a "single" transition
    reply = create(lastSentArr, lastTestOptions, lastSet);
  }
  return reply;
}

module.exports = { createResponce, adjacentWord, trainModel, idleQuestion }

