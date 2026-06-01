import * as assert from "node:assert";

import * as vscode from "vscode";

const EXTENSION_ID = "f0reth.inline-markers";

// The eight commands extension.ts registers via commands.registerCommand.
const EXPECTED_COMMANDS = [
  "inline-markers.bookmark.toggle",
  "inline-markers.bookmark.navigateNext",
  "inline-markers.bookmark.navigatePrevious",
  "inline-markers.bookmark.clearAll",
  "inline-markers.bookmark.deleteItem",
  "inline-markers.bookmark.clearFile",
  "inline-markers.bookmark._jump",
  "inline-markers.markers.refresh",
];

suite("extension — activation", () => {
  test("activate() resolves with a numeric activationDuration", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext, `extension ${EXTENSION_ID} should be present`);
    const result: unknown = await ext.activate();
    assert.ok(ext.isActive, "extension should be active after activate()");
    assert.ok(
      result !== null && typeof result === "object" && "activationDuration" in result,
      "activate() should return an object with activationDuration",
    );
    const duration: unknown = Reflect.get(result as object, "activationDuration");
    assert.strictEqual(typeof duration, "number", "activationDuration should be a number");
  });

  test("all inline-markers commands are registered", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext);
    await ext.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const command of EXPECTED_COMMANDS) {
      assert.ok(commands.includes(command), `command ${command} should be registered`);
    }
  });

  test("invoking a command with no active editor does not throw", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext);
    await ext.activate();
    // navigateNext early-returns when there is no active editor; this verifies the
    // command is wired through to the manager without surfacing an error.
    await assert.doesNotReject(() =>
      Promise.resolve(vscode.commands.executeCommand("inline-markers.bookmark.navigateNext")),
    );
  });
});
