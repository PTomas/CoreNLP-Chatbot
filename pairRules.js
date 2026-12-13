// Builds the word-pair rules adjacentWord checks before its general rules.
// Every models.json sentence is parsed with CoreNLP, and each dependency with the
// same label as the item's "type" becomes a rule, e.g.
//   "Its finally working out for me." (type advmod)
//   -> { dep: "advmod", words: ["working", "finally"], sentClass: "actions-positive" }
// The rules are saved to assets/pair-rules.json, which adjacentWord reads.
const fs = require("fs");
const path = require("path");
const axios = require("axios");

const SENTIMENT_URL = process.env.SENTIMENT_URL || "http://localhost:7000/sentiment";
const MODELS_FILE = path.join(__dirname, "assets/models.json");
const RULES_FILE = path.join(__dirname, "assets/pair-rules.json");

// A rule made only of these words ("do", "do you", "are you") would fire on almost any
// sentence, so it isn't kept. Add words here if a rule keeps catching the wrong sentences.
const FUNCTION_WORDS = ["do", "does", "did", "you", "i", "me", "it", "its", "to", "the", "a", "an",
  "is", "are", "am", "be", "what", "that", "this", "can", "will", "would", "should", "have", "has", "nt", "not"];

// "advmod(working/VBG/2, finally/RB/3)" -> { dep: "advmod", words: ["working", "finally"] }
// (same parsing as adjacentWord, so the words come out the same way)
function parseDependency(depString) {
  const depMatch = depString.toString().match(/^([a-z_]+)\((.+)\)$/i);
  if (!depMatch) return null;
  const words = [...depMatch[2].matchAll(/([^\/,\s()]+)\/([^\/,\s()]+)\/(\d+)/g)].map(m => m[1].toLowerCase());
  return { dep: depMatch[1], words };
}

async function parse(sentence) {
  const response = await axios.get(SENTIMENT_URL, { params: { text: sentence } });
  return (response.data.dependencies || []).flat().map(parseDependency).filter(Boolean);
}

async function buildRules() {
  const models = JSON.parse(fs.readFileSync(MODELS_FILE, "utf8"))[0];
  const rules = [];
  let skipped = 0;

  for (const items of Object.values(models)) {
    for (const item of items) {
      if (!item.sentence || !item.sentence.trim() || !item.type) continue;
      const deps = await parse(item.sentence);
      const matching = deps.filter(d => d.dep === item.type);
      matching.forEach(d => rules.push({ dep: d.dep, words: d.words, sentClass: item.contentType, sentence: item.sentence.trim() }));

      // A part of a sentence ("My chatbot", type nsubj) doesn't have its type when parsed alone.
      // Its main word is what fills that slot in a complete sentence, so the rule is
      // nsubj(*, chatbot): "*" is any word, so it matches "My chatbot is mean" -> nsubj(mean, chatbot).
      if (!matching.length) {
        const root = deps.find(d => d.dep === "root");
        if (root && item.type !== "root") {
          rules.push({ dep: item.type, words: ["*", root.words[0]], sentClass: item.contentType, sentence: item.sentence.trim() });
        } else {
          skipped++;// nothing to make a rule from
        }
      }
    }
  }

  // a pair that comes from sentences in different keys can't pick one class, so leave it out
  const id = rule => rule.dep + " " + rule.words.join(" ");
  const classesFor = {};
  rules.forEach(rule => (classesFor[id(rule)] = classesFor[id(rule)] || new Set()).add(rule.sentClass));
  const seen = new Set();
  let common = 0;
  const unique = rules.filter(rule => {
    if (classesFor[id(rule)].size > 1 || seen.has(id(rule))) return false;
    if (rule.words.every(word => word === "*" || FUNCTION_WORDS.includes(word))) { common++; return false; }
    seen.add(id(rule));
    return true;
  });
  const ambiguous = Object.values(classesFor).filter(set => set.size > 1).length;

  return { rules: unique, skipped, ambiguous, common };
}

// Called once when the bot starts. If CoreNLP isn't up yet it keeps the last saved
// rules and tries again every RETRY_MS, so starting the bot before CoreNLP is fine.
const RETRY_MS = 10000;
const MAX_TRIES = 30;

async function generatePairRules(tries = 1, once = false) {
  try {
    const { rules, skipped, ambiguous, common } = await buildRules();
    fs.writeFileSync(RULES_FILE, JSON.stringify(rules, null, 2) + "\n");
    console.log(`pair rules: saved ${rules.length} (left out: ${ambiguous} pairs more than one key has, ${common} made only of common words; ${skipped} sentences had no dependency matching their type)`);
  } catch (err) {
    const why = err.code === "ECONNREFUSED" ? "CoreNLP isn't running" : err.message;
    if (once) {
      console.log(`pair rules: ${why}, start it and run this again (the last saved rules are still being used)`);
    } else if (tries < MAX_TRIES) {
      console.log(`pair rules: ${why}, using the last saved rules and trying again in ${RETRY_MS / 1000}s`);
      setTimeout(() => generatePairRules(tries + 1), RETRY_MS);
    } else {
      console.log(`pair rules: gave up after ${tries} tries (${why}), using the last saved rules`);
    }
  }
}

// What adjacentWord uses. Reads the file each time, so new rules work without a restart.
function loadPairRules() {
  try {
    return JSON.parse(fs.readFileSync(RULES_FILE, "utf8"));
  } catch (err) {
    return [];// not generated yet
  }
}

module.exports = { generatePairRules, loadPairRules };

// "node pairRules.js" generates them once by hand
if (require.main === module) generatePairRules(1, true);
