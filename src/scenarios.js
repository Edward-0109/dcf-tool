// Scenarios: named sets of inputs that can be saved, loaded and compared.
//
// This file only decides what to save, where, and whether it's allowed. It has
// no buttons or display code; stage 4b connects it to the page.
//
// A scenario is saved exactly as typed (the text in every box) plus its
// currency, and only if the engine can value it. Scenarios live in the
// browser's storage box (localStorage), so they survive closing the page.
//
// It needs the engine and conversions to check a scenario before saving it:
//   - In Node (the tests):  require() loads them.
//   - In a web page:        load dcf-engine.js and conversions.js before this file.
//
// Works in two places without changes: require() in Node, a <script> tag in a page.

(function () {
  "use strict";

  const IN_NODE = typeof module !== "undefined" && module.exports;
  const DcfEngine = IN_NODE ? require("./dcf-engine.js") : globalThis.DcfEngine;
  const DcfConversions = IN_NODE ? require("./conversions.js") : globalThis.DcfConversions;
  if (!DcfEngine || !DcfConversions) {
    throw new Error("Load dcf-engine.js and conversions.js before scenarios.js.");
  }

  const STORAGE_KEY = "dcf-tool.scenarios";        // where scenarios live in the browser's storage
  const DAMAGED_KEY = "dcf-tool.scenarios.damaged"; // where unreadable saved data is moved aside
  const FORMAT_VERSION = 1;                         // change if the stored layout ever changes
  const MAX_NAME_LENGTH = 60;
  const CURRENCIES = ["$", "£", "€"];

  // The boxes a scenario remembers. Every scenario has these five single boxes
  // and five growth rates, all as typed text...
  const REQUIRED_BOXES = ["currentRevenue", "discountRate", "terminalGrowthRate", "netDebt", "sharesOutstanding"];
  const YEARS = 5;

  // ...and its margin, either as one box (fcfMargin, as saved before stage 6) or
  // five yearly boxes (fcfMargins). Stage 6 also added the exit multiple and two
  // settings, which older scenarios don't have. Each optional box is listed with
  // a check of what it must hold when it's there.
  const OPTIONAL_BOXES = {
    fcfMargin: isText,
    fcfMargins: isFiveTexts,
    exitMultiple: isText,
    terminalMethod: isText,  // "growth" or "exitMultiple"; the engine checks which
    midYear: function (value) {
      return typeof value === "boolean";
    },
  };

  function isText(value) {
    return typeof value === "string";
  }

  function isFiveTexts(list) {
    return Array.isArray(list) && list.length === YEARS && list.every(isText);
  }

  const UNAVAILABLE_MESSAGE =
    "Saving scenarios isn't available in this browser (for example in some " +
    "private-browsing windows). Everything else still works.";
  const WRITE_FAILED_MESSAGE =
    "That change couldn't be saved because this browser's storage is full or " +
    "turned off. Nothing already saved has been lost.";
  const DAMAGED_MESSAGE =
    "Your saved scenarios couldn't be read, so they've been set aside and a " +
    "fresh list started. The old data hasn't been deleted.";

  // ---------- Checking a scenario ----------

  // True if `inputs` has the text of every required box, a margin (one or five),
  // and any optional box it has holds the right kind of thing.
  function hasEveryBox(inputs) {
    return (
      inputs !== null &&
      typeof inputs === "object" &&
      REQUIRED_BOXES.every(function (key) {
        return isText(inputs[key]);
      }) &&
      isFiveTexts(inputs.revenueGrowthRates) &&
      (inputs.fcfMargin !== undefined || inputs.fcfMargins !== undefined) &&
      Object.keys(OPTIONAL_BOXES).every(function (key) {
        return inputs[key] === undefined || OPTIONAL_BOXES[key](inputs[key]);
      })
    );
  }

  // A fresh copy of just the boxes, so nothing outside the store can change what's saved.
  // Optional boxes are only copied when they're there, so an older scenario stays as it was.
  function copyInputs(inputs) {
    const copy = {};
    REQUIRED_BOXES.forEach(function (key) {
      copy[key] = inputs[key];
    });
    copy.revenueGrowthRates = inputs.revenueGrowthRates.slice();
    Object.keys(OPTIONAL_BOXES).forEach(function (key) {
      if (inputs[key] !== undefined) {
        copy[key] = Array.isArray(inputs[key]) ? inputs[key].slice() : inputs[key];
      }
    });
    return copy;
  }

  function copyScenario(scenario) {
    return { name: scenario.name, currency: scenario.currency, inputs: copyInputs(scenario.inputs) };
  }

  // Messages explaining why a currency and set of inputs can't be saved; empty if they can.
  // Validity is the engine's decision: this converts the text and asks calculateDcf.
  function problemsWithContents(inputs, currency) {
    const errors = [];
    if (!CURRENCIES.includes(currency)) {
      errors.push("Currency must be $, £ or €.");
    }
    if (!hasEveryBox(inputs)) {
      errors.push("Every input box needs to be included in a scenario.");
      return errors;
    }
    const result = DcfEngine.calculateDcf(DcfConversions.toEngineInputs(inputs));
    return result.ok ? errors : errors.concat(result.errors);
  }

  // Finds a scenario by name, ignoring capitals and spaces at either end. -1 if none.
  function findIndex(scenarios, name) {
    const wanted = String(name === undefined || name === null ? "" : name).trim().toLowerCase();
    return scenarios.findIndex(function (scenario) {
      return scenario.name.toLowerCase() === wanted;
    });
  }

  // ---------- Reading what's stored ----------

  function isStoredScenario(scenario) {
    return (
      scenario !== null &&
      typeof scenario === "object" &&
      typeof scenario.name === "string" &&
      CURRENCIES.includes(scenario.currency) &&
      hasEveryBox(scenario.inputs)
    );
  }

  function isStoredData(data) {
    return (
      data !== null &&
      typeof data === "object" &&
      data.version === FORMAT_VERSION &&
      Array.isArray(data.scenarios) &&
      data.scenarios.every(isStoredScenario)
    );
  }

  // ---------- The store ----------

  // Makes a scenario store connected to `storage`: the browser's localStorage in
  // a page, or createMemoryStorage() in tests. Pass null if storage is blocked.
  function createStore(storage) {
    let problem = null; // set if damaged saved data had to be moved aside

    function isAvailable() {
      if (!storage) {
        return false;
      }
      try {
        storage.getItem(STORAGE_KEY);
        return true;
      } catch (error) {
        return false; // the browser refuses even to read
      }
    }

    // Moves unreadable data to the first free backup entry, so it's never deleted.
    function setAside(text) {
      let key = DAMAGED_KEY;
      for (let n = 2; storage.getItem(key) !== null; n++) {
        key = DAMAGED_KEY + "." + n;
      }
      storage.setItem(key, text);
      storage.removeItem(STORAGE_KEY);
    }

    // Every saved scenario, read fresh each time so two open tabs stay in step.
    function readAll() {
      if (!isAvailable()) {
        return [];
      }
      const text = storage.getItem(STORAGE_KEY);
      if (text === null) {
        return [];
      }
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = null; // not readable at all
      }
      if (isStoredData(data)) {
        return data.scenarios;
      }
      try {
        setAside(text);
        problem = DAMAGED_MESSAGE;
      } catch (error) {
        problem = "Your saved scenarios couldn't be read.";
      }
      return [];
    }

    // Saves the whole list. Returns true if the browser accepted it.
    function writeAll(scenarios) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({ version: FORMAT_VERSION, scenarios: scenarios }));
        return true;
      } catch (error) {
        return false;
      }
    }

    // Messages explaining why `name` can't be used; empty if it can.
    // `ownIndex` lets a scenario keep its own name when renaming.
    function problemsWithName(scenarios, name, ownIndex) {
      const clean = String(name === undefined || name === null ? "" : name).trim();
      if (clean === "") {
        return ["Give the scenario a name."];
      }
      if (clean.length > MAX_NAME_LENGTH) {
        return ["Scenario names can be up to " + MAX_NAME_LENGTH + " characters long."];
      }
      const existing = findIndex(scenarios, clean);
      if (existing !== -1 && existing !== ownIndex) {
        return [
          "A scenario called \"" + scenarios[existing].name + "\" already exists. " +
            "Choose another name, or update that scenario instead.",
        ];
      }
      return [];
    }

    function notFound(name) {
      return { ok: false, errors: ["There's no saved scenario called \"" + String(name).trim() + "\"."] };
    }

    // Writes the list and reports the result in the usual { ok, errors } shape.
    function finish(scenarios) {
      return writeAll(scenarios) ? { ok: true } : { ok: false, errors: [WRITE_FAILED_MESSAGE] };
    }

    // All saved scenarios, in the order they were created. Each is a copy:
    // { name, currency, inputs }, with inputs exactly as typed.
    function list() {
      return readAll().map(copyScenario);
    }

    // One scenario by name (capitals don't matter), or null if there isn't one.
    function get(name) {
      const scenarios = readAll();
      const index = findIndex(scenarios, name);
      return index === -1 ? null : copyScenario(scenarios[index]);
    }

    // Saves the boxes under a new name. Never overwrites an existing scenario.
    function saveNew(name, inputs, currency) {
      if (!isAvailable()) {
        return { ok: false, errors: [UNAVAILABLE_MESSAGE] };
      }
      const scenarios = readAll();
      const errors = problemsWithName(scenarios, name, -1).concat(problemsWithContents(inputs, currency));
      if (errors.length > 0) {
        return { ok: false, errors: errors };
      }
      scenarios.push({ name: String(name).trim(), currency: currency, inputs: copyInputs(inputs) });
      return finish(scenarios);
    }

    // Replaces an existing scenario's boxes and currency. Its name and place stay the same.
    function update(name, inputs, currency) {
      if (!isAvailable()) {
        return { ok: false, errors: [UNAVAILABLE_MESSAGE] };
      }
      const scenarios = readAll();
      const index = findIndex(scenarios, name);
      if (index === -1) {
        return notFound(name);
      }
      const errors = problemsWithContents(inputs, currency);
      if (errors.length > 0) {
        return { ok: false, errors: errors };
      }
      scenarios[index].currency = currency;
      scenarios[index].inputs = copyInputs(inputs);
      return finish(scenarios);
    }

    // Gives a scenario a new name. It keeps its place in the list.
    function rename(oldName, newName) {
      if (!isAvailable()) {
        return { ok: false, errors: [UNAVAILABLE_MESSAGE] };
      }
      const scenarios = readAll();
      const index = findIndex(scenarios, oldName);
      if (index === -1) {
        return notFound(oldName);
      }
      const errors = problemsWithName(scenarios, newName, index);
      if (errors.length > 0) {
        return { ok: false, errors: errors };
      }
      scenarios[index].name = String(newName).trim();
      return finish(scenarios);
    }

    function remove(name) {
      if (!isAvailable()) {
        return { ok: false, errors: [UNAVAILABLE_MESSAGE] };
      }
      const scenarios = readAll();
      const index = findIndex(scenarios, name);
      if (index === -1) {
        return notFound(name);
      }
      scenarios.splice(index, 1);
      return finish(scenarios);
    }

    return {
      isAvailable: isAvailable,
      list: list,
      get: get,
      saveNew: saveNew,
      update: update,
      rename: rename,
      remove: remove,
      // A plain-English note if saved data had to be set aside, otherwise null.
      problem: function () {
        readAll(); // make sure the stored data has been checked
        return problem;
      },
    };
  }

  // A pretend storage box that forgets everything when the program ends.
  // Used by the tests, and handy for trying the store out by hand.
  function createMemoryStorage() {
    const items = new Map();
    return {
      getItem: function (key) {
        return items.has(key) ? items.get(key) : null;
      },
      setItem: function (key, value) {
        items.set(key, String(value));
      },
      removeItem: function (key) {
        items.delete(key);
      },
    };
  }

  const DcfScenarios = {
    createStore: createStore,
    createMemoryStorage: createMemoryStorage,
  };

  if (IN_NODE) {
    module.exports = DcfScenarios;
  } else {
    globalThis.DcfScenarios = DcfScenarios;
  }
})();
