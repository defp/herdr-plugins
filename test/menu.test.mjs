// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { APPS, checkLetters, menuAction } from "../mods/cc-new-menu/apps.js";

const shown = (...keys) => keys.map((key) => ({ key }));

test("an app's letter starts it, whatever the case", () => {
  const apps = shown("fa", "tuicr", "nvim", "lazygit", "yazi");
  for (const key of ["fa", "tuicr", "nvim", "lazygit", "yazi"]) {
    const app = apps.findIndex((a) => a.key === key);
    assert.deepEqual(menuAction(APPS[key].letter, apps, 4), { app });
    assert.deepEqual(menuAction(APPS[key].letter.toUpperCase(), apps, 4), { app });
  }
});

test("an app that isn't shown has no key", () => {
  assert.equal(menuAction("y", shown("fa"), 0), null);
});

test("digits pick agents, only as many as are shown", () => {
  assert.deepEqual(menuAction("1", [], 3), { agent: 0 });
  assert.deepEqual(menuAction("3", [], 3), { agent: 2 });
  assert.deepEqual(menuAction("2", shown("fa"), 2), { agent: 1 });
  assert.equal(menuAction("4", [], 3), null);
  assert.equal(menuAction("0", [], 3), null);
});

test("the menu's own keys, and the ones it ignores", () => {
  assert.deepEqual(menuAction("enter", [], 0), { terminal: true });
  assert.deepEqual(menuAction("return", [], 0), { terminal: true });
  assert.deepEqual(menuAction("n", [], 0), { space: true });
  assert.deepEqual(menuAction("w", [], 0), { worktree: "new" });
  assert.deepEqual(menuAction("o", [], 0), { worktree: "open" });
  assert.equal(menuAction("Escape", [], 0), null);
  assert.equal(menuAction("g", [], 0), null);
});

test("letters must be one per app and not the menu's own keys", () => {
  assert.doesNotThrow(() => checkLetters());
  assert.throws(() => checkLetters({ one: { letter: "x" }, two: { letter: "x" } }), /needs a letter/);
  assert.throws(() => checkLetters({ one: { letter: "n" } }), /needs a letter/);
  assert.throws(() => checkLetters({ one: { letter: "A" } }), /needs a letter/);
  assert.throws(() => checkLetters({ one: {} }), /needs a letter/);
});
