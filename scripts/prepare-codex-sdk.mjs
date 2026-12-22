import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const entry = fileURLToPath(import.meta.resolve('@openai/codex-sdk'));
const packageFile = path.resolve(path.dirname(entry), '../package.json');
const {version} = JSON.parse(fs.readFileSync(packageFile, 'utf8'));

// The SDK writes the prompt to a child pipe without an error listener.
// A CLI exiting before reading the prompt should fail its task via the SDK's
// exit-code path, without an unhandled EPIPE taking the bridge offline.
if (version === '0.176.0') {
 const source = fs.readFileSync(entry, 'utf8');
 const writePrompt = '\t\tchild.stdin.write(args.input);';
 const handler = '\t\tchild.stdin.on("error", (err) => { if (err.code !== "EPIPE") spawnError ??= err; });';
 if (!source.includes(handler)) {
  if (source.split(writePrompt).length !== 2) {
   throw Error('Unexpected Codex SDK layout. Check the child stdin error handler before installing.');
  }
  fs.writeFileSync(entry, source.replace(writePrompt, handler+'\n'+writePrompt));
 }
}
