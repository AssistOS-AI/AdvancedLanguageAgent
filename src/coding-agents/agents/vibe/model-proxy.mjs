import { childProcess, jsonLines, manageChildren } from '../../observation-transport.mjs';
import { modelRpc } from '../../model-rpc.mjs';
import { vibeModels } from './models.mjs';
import { createVibeObserver } from './stream.mjs';

export async function proxyVibe(binary, emit, startModels) {
  const child = childProcess(binary, [], process.env);
  const rpc = modelRpc(record => child.stdin.write(JSON.stringify(record) + '\n'));
  const models = vibeModels(rpc.request), observe = createVibeObserver(emit);
  let closeModels;
  const stop = manageChildren([child], () => { closeModels?.(); rpc.close(); process.stdin.unpipe(); process.stdin.pause(); });
  child.on('error', () => stop(1)); child.on('close', code => stop(code || 0));
  child.stdout.on('data', jsonLines(record => {
    if (rpc.receive(record)) return;
    models.receive(record); observe(record);
    if (!process.stdout.write(JSON.stringify(record) + '\n')) child.stdout.pause();
  }, () => stop(1)));
  process.stdout.on('drain', () => child.stdout.resume());
  process.stdin.on('data', jsonLines(record => models.client(record), () => stop(1)));
  process.stdin.pipe(child.stdin);
  process.stdin.once('end', () => child.stdin.end());
  closeModels = await startModels(models).catch(error => { stop(1); throw error; });
}
