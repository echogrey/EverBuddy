// Group names are hints from the paired owner's message, never an access grant.
export function namesOf(target) {
  return [target.name,...(target.aliases||[])].filter(Boolean);
}

export function matchingGroups(targets, request) {
  const ids = new Set(request.match(/oc_[A-Za-z0-9_-]+/g)||[]);
  const text = request.toLowerCase();
  return targets.filter(target => ids.has(target.id) || namesOf(target).some(name=> {
    // An ID used as a fallback label must match the entire ID.
    if (/^oc_/.test(name)) return ids.has(name);
    return text.includes(name.toLowerCase());
  }));
}

export function requireNamedGroup(targets, request, group) {
  const matches = matchingGroups(targets,request);
  if (matches.length!==1 || matches[0].id!==group) throw Error('群名称不明确，请明确指定唯一目标');
}

// An omitted tool argument cannot turn a request about an unknown group into a
// lookup of every chat. Accept an unqualified group question or an explicit overview.
export function asksGroupOverview(request) {
  const text=request.replace(/[\s，,。！!？?]/g,'');
  if (/oc_|除外|除了|仅限|只看|不要|不用|别查|不想|不必|无需/.test(text)) return false;
  const parts=text.split(/群聊?/);
  if (parts.length!==2 || text.length>120) return false;
  const [prefix, subject]=parts;
  const leftover=prefix.replace(/麻烦|帮我|给我|想问|问下|请|能否|查|看看?|汇总|一下|刚才|最近|之前|今天|昨天|现在|目前|的|我|在|所有|全部|各个?|这些|每个|已授权|已登记|几个/g,'');
  return !leftover && /^(?:中|里)?(?:的|刚才|最近|之前|今天|昨天|现在|目前|那些|这几条|有什么|有哪些|正在处理|发的|画的|提醒)*(?:任务|进度|状态|图片|图|处理)/.test(subject)
    && !/(?:指定|某个|针对|只要|只查|只想|里叫|那个|这个|名为|仅查|限于)/.test(subject);
}

export function namedDraftTarget(text) {
  return String(text||'').trim().match(/^(?:请|好[，, ]*)?(?:就)?把(.{1,100}?)(?:的)?(?:那份|这份|那条|这条)(?:发送|发)(?:了吧|吧|出去吧|出去|掉吧)[。！!\s]*$/)?.[1]?.trim();
}
