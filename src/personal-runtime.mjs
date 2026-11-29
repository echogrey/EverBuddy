import os from 'node:os';

// The caller supplies sender.owner from the verified Feishu pairing, never message text.
// Legacy installations without an explicit mode retain their previous restricted behavior.
export function useLocalPrivateRuntime(config, {chatType, sender, summaryMode, scheduledTask} = {}) {
  return config.privateRuntime?.mode === 'local' && chatType === 'p2p' &&
    sender?.type === 'user' && sender.owner === true && !summaryMode && !scheduledTask;
}

export function localPrivateThreadOptions(config) {
  return {workingDirectory: config.privateRuntime.workingDirectory || os.homedir(), skipGitRepoCheck:true};
}
