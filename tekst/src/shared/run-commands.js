'use strict';
// Guard for SuperDoc 1.47.2's backspaceNextToRun / deleteNextToRun (unchanged in 1.47.7, the last 1.x release).
// Every SuperDoc editor gets the same Backspace/Delete keymap, also the small rich-text editors without a `run` node
// (the comments sidebar's comment and reply inputs, built with getRichTextExtensions()). There `schema.nodes.run` is
// undefined, so `prevNode?.type !== runType` is false for a missing node and `prevNode.content` throws:
// Backspace at the start of the input's first paragraph and Delete at the end of its last one raised
// "Cannot read properties of null (reading 'content')" (reported from Slova 1.1.1). Both commands only deal with
// `run` nodes, so in a schema without one they now return false and the keymap goes on to its next command.
//
// guardRunCommands(editor) patches the `commands` getter of SuperDoc's ExtensionService (not exported; reached
// through any editor's extensionService), which every editor's CommandService reads once when it is created:
// editors created afterwards get the guarded commands. Returns true when the guard is (or already was) in place.

const GUARDED = ['backspaceNextToRun', 'deleteNextToRun'];
const MARK = '__slovaRunCommandGuard';

function guardRunCommands(editor) {
  const service = editor && editor.extensionService;
  const proto = service && Object.getPrototypeOf(service);
  if (!proto) return false;
  if (proto[MARK]) return true;
  const desc = Object.getOwnPropertyDescriptor(proto, 'commands');
  if (!desc || typeof desc.get !== 'function') return false;
  Object.defineProperty(proto, 'commands', {
    ...desc,
    get() {
      const commands = desc.get.call(this);
      const nodes = this.schema && this.schema.nodes;
      if (commands && nodes && !nodes.run) for (const name of GUARDED) if (commands[name]) commands[name] = () => () => false;
      return commands;
    },
  });
  Object.defineProperty(proto, MARK, { value: true });
  return true;
}

module.exports = { guardRunCommands, GUARDED };
