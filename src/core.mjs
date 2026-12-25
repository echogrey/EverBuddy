import {namedDraftTarget} from './private-group-targets.mjs';
import {shortReviewAffirmative} from './review-short-context.mjs';
import {mayClassifyReview} from './review-intent.mjs';
import {naturalReviewApproval,naturalReviewExecution,naturalReviewCancel,naturalReviewOrdinal,naturalReviewQuotedText} from './group-review.mjs';
import {asQuotaError,quotaMessage} from './quota-errors.mjs';
import {startTask,recordOperation,finishTask,formatTask} from './task-records.mjs';
import {ProgressReporter} from './progress.mjs';
import {conversationKey} from './message-delivery.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {admitBot,defaultBotMessages} from './bot-access.mjs';
import {localDate} from './private-day-history.mjs';
import {mentionTargets} from './mentions.mjs';
import {resolveIncomingMentions,hasMentionKey,removeMentionKey} from './incoming-mentions.mjs';

export function splitText(text, limit = 6000) {
  const parts = [];
  let part = '';
  for (const char of String(text)) {
    if (Buffer.byteLength(part + char) > limit) { parts.push(part); part = ''; }
    part += char;
  }
  if (part) parts.push(part);
  return parts;
}

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'state.json');
    this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) :
      { users: [], pairing: crypto.randomBytes(12).toString('hex'), threads: {}, seen: {}, jobs: {} };
    for (const job of Object.values(this.data.jobs)) {
      if (['running','delivering'].includes(job.status)) job.status = 'interrupted';
    }
    for(const records of Object.values(this.data.taskRecords||{}))for(const r of records)if(['running','delivering'].includes(r.status)){r.status='interrupted';r.progress='服务重启，先核查已有交付再继续';}
    this.save();
  }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  claim(id) {
    if (this.data.seen[id]) return false;
    const cutoff = Date.now() - 7 * 86400000;
    for (const [key, at] of Object.entries(this.data.seen)) if (at < cutoff) delete this.data.seen[key];
    this.data.seen[id] = Date.now();
    this.save();
    return true;
  }
}

export class Bot {
  constructor({ store, agent, send, sendNativeMention=null, groupMentionTargets=null, resolveUnknownGroupMentions=null, prepareMedia, onFinalResponse = async () => {}, addThinking = async () => null, removeThinking = async () => {}, resolveSender = async () => null, onConversation = () => {}, onOwnerMessage = () => {}, freshHumanRequest = async () => null, onObserved = () => {}, shouldReply = () => false, prepareContext = async () => ({text:"",images:[]}), privateDaySettings = () => null, shouldRotatePrivate = () => false, loadPrivateDay = async () => '', historyLimit = () => 40, botMessages = () => defaultBotMessages, groupAccess = () => 'member', botOpenId = '', allowedUsers = [], timeoutMs = 600000, log = () => {} }) {
    Object.assign(this, { store, agent, send, sendNativeMention, prepareMedia, addThinking, removeThinking, resolveSender, prepareContext, privateDaySettings, shouldRotatePrivate, loadPrivateDay, onConversation, onOwnerMessage, freshHumanRequest, onObserved, shouldReply, historyLimit, botMessages, groupAccess, botOpenId, allowedUsers, timeoutMs, log });
    this.onFinalResponse=onFinalResponse;
    this.groupMentionTargets=groupMentionTargets||((chatId)=>mentionTargets(this.store.data,chatId));
    this.resolveUnknownGroupMentions=resolveUnknownGroupMentions;
    this.active = new Map();
    this.pending = new Set();
    this.queues = new Map();
    this.queueCounts = new Map();
    this.epochs = new Map();
  }
  // Synchronous acceptance and deduplication; do not wait for an LLM inside the WS callback.
  accept(event) {
    const { message: m, sender } = event ?? {};
    const user = sender?.sender_id?.open_id;
    if (!m?.message_id || !m.chat_id || !user || !['user','bot'].includes(sender.sender_type) || !['p2p', 'group'].includes(m.chat_type)) return;
    if(m.chat_type==='group'){const owner=sender.sender_type==='user'&&(this.allowedUsers.length?this.allowedUsers:this.store.data.users).includes(user);if(!owner&&!this.groupAccess({chatId:m.chat_id,senderId:user,senderType:sender.sender_type,owner}))return;}
    // Consume project commands before ordinary chat, memory and host routing.
    if(this.projects?.route(event))return;
    if(this.sessionRelay&&m.chat_type==='group'){
      let receipt;
      try{receipt=this.sessionRelay(event)}catch{receipt='接力收件失败，请稍后重新提交。'}
      if(receipt!==null){
        if(receipt&&this.store.claim(m.message_id)){
          const task=Promise.resolve().then(()=>this.send(m.chat_id,receipt,crypto.randomUUID(),m.thread_id?{replyToMessageId:m.message_id,topicId:m.thread_id}:{}))
            .catch(()=>this.log('relay_receipt_failed',{messageId:m.message_id})).finally(()=>this.pending.delete(task));
          this.pending.add(task);
        }
        return;
      }
    }
    if(sender.sender_type==='user'&&(m.chat_type==='group'?this.store.data.groups?.includes(m.chat_id):(this.allowedUsers.length?this.allowedUsers:this.store.data.users).includes(user))){
      try{this.onObserved({message:m,sender});}catch(error){this.log('companionship_observe_failed',{error:error.message});}
    }
    if(m.chat_type==='group'&&sender.sender_type==='user'&&this.store.data.groups?.includes(m.chat_id)){
      const policy=this.botMessages(m.chat_id),turn=this.store.data.botRounds?.[m.chat_id],mentions=m.mentions||[],created=Number(m.create_time);
      if(policy?.enabled&&turn?.count>=policy.maxRounds&&Number.isFinite(created)&&created>0&&created+60000>turn.lastAt&&created<=Date.now()+60000&&!(turn.humanResetIds||[]).includes(m.message_id)&&turn.humanResetId!==m.message_id&&mentions.some(x=>x.id?.open_id!==this.botOpenId&&policy.allowlist?.includes(x.id?.open_id))){
        this.store.data.botRounds[m.chat_id]={count:0,lastAt:0,humanResetId:m.message_id,humanResetIds:[...(turn.humanResetIds||[]),m.message_id].slice(-100)};this.store.save();
      }
    }
    const directReply=sender.sender_type==='user'&&this.store.data.groups?.includes(m.chat_id)&&this.shouldReply({message:m,sender});
    if (!directReply && m.chat_type === 'group' && (!this.botOpenId || !m.mentions?.some(mention => mention.id?.open_id === this.botOpenId))) {
      if(this.store.data.groups?.includes(m.chat_id)&&['image','post'].includes(m.message_type)&&(m.message_type==='image'||String(m.content||'').includes('image_key'))){
        this.store.data.recentMedia??={};const entries=this.store.data.recentMedia[m.chat_id]||[];
        this.store.data.recentMedia[m.chat_id]=[...entries.filter(x=>x.message.message_id!==m.message_id&&Date.now()-x.at<7200000),{at:Date.now(),sender:user,message:m}].slice(-30);this.store.save();
        if(this.prepareMedia){const task=Promise.resolve().then(()=>this.prepareMedia(m,AbortSignal.timeout(30000))).catch(()=>this.log('group_media_cache_failed',{chatId:m.chat_id,messageId:m.message_id})).finally(()=>this.pending.delete(task));this.pending.add(task);}
      }
      return;
    }
    if (!this.store.claim(m.message_id)) return;
    if(sender.sender_type==='bot'){
      const policy=this.botMessages(m.chat_id),admitted=admitBot({state:this.store.data,message:m,sender,botOpenId:this.botOpenId,policy});this.store.save();
      if(!admitted){
        const turn=this.store.data.botRounds?.[m.chat_id];
        if(policy.enabled&&policy.allowlist.includes(user)&&turn?.count>=policy.maxRounds){
          const snapshot=JSON.stringify(turn);let recovery;
          recovery=Promise.resolve().then(()=>this.freshHumanRequest(m,sender,structuredClone(turn))).then(id=>{
            const current=this.store.data.botRounds?.[m.chat_id],latest=this.botMessages(m.chat_id);
            if(!id||JSON.stringify(current)!==snapshot||!latest.enabled||!latest.allowlist.includes(user)||!this.store.data.groups?.includes(m.chat_id)||!this.groupAccess({chatId:m.chat_id,senderId:user,senderType:'bot',owner:false})||(current.humanResetIds||[]).includes(id)||current.humanResetId===id)return;
            this.store.data.botRounds[m.chat_id]={count:0,lastAt:0,humanResetId:id,humanResetIds:[...(current.humanResetIds||[]),id].slice(-100)};
            const allowed=admitBot({state:this.store.data,message:m,sender,botOpenId:this.botOpenId,policy:latest});this.store.save();if(allowed)this.enqueue(event);
          }).catch(error=>this.log('bot_recovery_failed',{error:error.message})).finally(()=>this.pending.delete(recovery));
          this.pending.add(recovery);
        }
        return;
      }
    }else if(m.chat_type==='group' && this.store.data.groups?.includes(m.chat_id)){
      this.store.data.botRounds??={};this.store.data.botRounds[m.chat_id]={count:0,lastAt:0,humanResetId:this.store.data.botRounds[m.chat_id]?.humanResetId,humanResetIds:this.store.data.botRounds[m.chat_id]?.humanResetIds||[]};this.store.save();
    }
    this.enqueue(event);
  }
  enqueue(event){
    const {message:m,sender}=event,user=sender.sender_id.open_id;
    const key=conversationKey(m,user);
    let command='';try{command=JSON.parse(m.content).text||'';}catch{}
    for(const mention of m.mentions||[])if(mention.id?.open_id===this.botOpenId&&mention.key)command=removeMentionKey(command,mention.key);
    command=command.trim();
    const control=['/help','帮助','/ping','/status','查看进度','/stop','停止任务','/new','新建会话'].includes(command);
    let work;
    if(control)work=this.handle(event);
    else {
      const count=this.queueCounts.get(key)||0;
      if(count>=20){work=this.send(m.chat_id,'当前会话已有20条请求等待处理，请稍后再发送。',crypto.randomUUID(),m.thread_id?{replyToMessageId:m.message_id,topicId:m.thread_id}:{});}
      else{
        const epoch=this.epochs.get(key)||0;this.queueCounts.set(key,count+1);
        work=(this.queues.get(key)||Promise.resolve()).catch(()=>{}).then(()=>{this.queueCounts.set(key,(this.queueCounts.get(key)||1)-1);if((this.epochs.get(key)||0)!==epoch)return;return this.handle(event);});
        this.queues.set(key,work);
        work.finally(()=>{if(this.queues.get(key)===work)this.queues.delete(key);}).catch(()=>{});
      }
    }
    const promise = work.catch(error => {
      this.log('handler_failed', { error: error.message });
    }).finally(() => this.pending.delete(promise));
    this.pending.add(promise);
  }
  async handle({ message: m, sender, quotaRetry = false, quotaReviewApproved = false }) {
    const user = sender.sender_id.open_id;
    const key = conversationKey(m,user);
    const isBot = sender.sender_type === 'bot';
    const owner = !isBot && (this.allowedUsers.length ? this.allowedUsers.includes(user) : this.store.data.users.includes(user));
    const role=m.chat_type==='group'?this.groupAccess({chatId:m.chat_id,senderId:user,senderType:sender.sender_type,owner}):null;
    if(m.chat_type==='group'&&!owner&&!role)return;
    this.store.data.groups ??= [];
    this.store.data.history ??= {};
    if (m.chat_type === 'group' && owner && !this.store.data.groups.includes(m.chat_id)) {
      this.store.data.groups.push(m.chat_id); this.store.save();
    }
    const reply = async (text,{mentionBot=false}={}) => {
      let index = 0;
      for (const part of splitText(isBot?text.replace(/<at\b[^>]*>[\s\S]*?<\/at>/gi,''):text)) {
        const uuid = crypto.createHash('sha256').update(`${m.message_id}:${index++}:${part}`).digest('hex').slice(0, 32);
        await this.send(m.chat_id, isBot&&mentionBot ? '<at user_id="'+user+'"></at> '+part : part, uuid,m.thread_id?{replyToMessageId:m.message_id,topicId:m.thread_id}:{});
      }
    };
    let text = '';
    try { text = JSON.parse(m.content).text?.trim() ?? ''; } catch { /* Invalid input */ }
    for (const mention of m.mentions ?? []) {
      if (mention.id?.open_id === this.botOpenId && mention.key) text = removeMentionKey(text,mention.key);
    }
    text = text.trim();
    if(isBot && (text.startsWith('/') || ['停止任务','新建会话','查看进度','帮助'].includes(text)))return;
    const permitted = owner || (m.chat_type === 'group' && this.store.data.groups.includes(m.chat_id));
    if (!permitted) {
      const expected = this.store.data.pairing;
      if (m.chat_type === 'p2p' && !this.allowedUsers.length && !this.store.data.users.length && expected && text === `/pair ${expected}`) {
        this.store.data.users = [user];
        this.store.data.pairing = null;
        this.store.data.chats ??= {}; this.store.data.chats[m.chat_id] = { type: m.chat_type };
        this.store.data.ownerPrivateChats ??= {}; this.store.data.ownerPrivateChats[user]=m.chat_id;
        this.store.save();
        await reply('配对成功。现在可以直接发任务；发送 /help 查看命令。');
      }
      return;
    }
    if(owner&&m.chat_type==='p2p'&&this.store.data.ownerPrivateChats?.[user]!==m.chat_id){this.store.data.ownerPrivateChats??={};this.store.data.ownerPrivateChats[user]=m.chat_id;this.store.save();}
    if(!isBot && m.chat_type==='group'){
      this.store.data.mentionDirectory??={};const directory=this.store.data.mentionDirectory[m.chat_id]??={};
      for(const mention of m.mentions||[]){const id=mention.id?.open_id;if(id&&id!==this.botOpenId&&['user','bot'].includes(mention.mentioned_type))directory[id]={id,name:mention.name||id,type:mention.mentioned_type};}
    }
    if (m.chat_type === 'group' && m.message_type === 'file') { await reply('群聊目前只处理文字、图片和表情，不读取文件附件。'); return; }
    this.store.data.chats ??= {}; this.store.data.chats[m.chat_id] = { type: m.chat_type };
    if(m.thread_id){this.store.data.topics??={};this.store.data.topics[m.thread_id]={chatId:m.chat_id,rootMessageId:m.root_id||m.message_id};}
    this.store.save();
    // Selection can wait on Feishu or Codex. Keep it cancellable until dispatch.
    const tryReview = async method => {
      const ctx = {scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,
        senderType:'user',senderId:user,sourceId:m.message_id,originalText:text};
      if (!this.groupReviews.list(ctx).length) return false;
      const controller = new AbortController();
      const stillValid = () => !controller.signal.aborted && this.active.get(key) === controller;
      this.active.set(key,controller);
      try {
        const result = await this.groupReviews[method](ctx,{
          history:this.store.data.history[key]||[],signal:controller.signal,stillValid
        });
        if (result) await reply('已按确认发送到原群。');
        return Boolean(result) || !stillValid();
      } catch (error) {
        if (stillValid()) await reply(error.message);
        return true;
      } finally {
        if (this.active.get(key) === controller) this.active.delete(key);
      }
    };
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&naturalReviewExecution(text)&&this.groupReviews){const ctx={scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text};if(this.groupReviews.list(ctx).length){try{const result=await this.groupReviews.approveExecutionNatural(ctx);await reply(result.imageSent&&result.reminderCancelled?'已按确认取消群提醒并发送图片。':result.compositeDone?'已按确认完成组合任务。':result.reminderCancelled?'已按确认取消群提醒。':result.documentCreated?'已按确认创建群文档：'+result.url:result.imageArchived?'已按确认归档群图片。':result.documentImageInserted?'已按确认向群文档插入图片。':'已按确认更新群文档。');}catch(error){await reply(error.message);}return;}}
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&(naturalReviewApproval(text)||naturalReviewOrdinal(text))&&this.groupReviews){
      const ctx={scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text};
      if(this.groupReviews.list(ctx).length){try{await this.groupReviews.approveNatural(ctx);await reply('已按确认发送到原群。');}catch(error){await reply(error.message);}return;}
    }
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&naturalReviewQuotedText(text)&&this.groupReviews){
      const ctx={scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text};
      if(this.groupReviews.list(ctx).length){try{const result=await this.groupReviews.approveQuoted(ctx);if(result){await reply('已按确认发送到原群。');return;}}catch(error){await reply(error.message);return;}}
    }
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&(namedDraftTarget(text)||/^(?:(?:发给|发送给|发送到|发到).{1,100}|发.{1,100}的(?:吧)?[。！!\s]*)$/.test(text))&&this.groupReviews){
      if(await tryReview('approveNamed'))return;
    }
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&typeof m.parent_id==='string'&&m.parent_id&&shortReviewAffirmative(text)&&this.groupReviews){
      const ctx={scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text,replyTo:m.parent_id};
      if(this.groupReviews.list(ctx).length){try{await this.groupReviews.approveReferenced(ctx);await reply('已按确认发送到原群。');}catch(error){await reply(error.message);}return;}
    }
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&shortReviewAffirmative(text)&&this.groupReviews?.approveImmediate){if(await tryReview('approveImmediate'))return;}
    const approval=owner&&m.chat_type==='p2p'&&text.match(/^确认(?:发送|创建|执行) ([A-F0-9]{16})$/);
    if(approval&&this.groupReviews){try{const result=await this.groupReviews.approve({scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text},approval[1]);await reply(result?.imageSent&&result?.reminderCancelled?'已按确认取消群提醒并发送图片。':result?.reminderCancelled?'已按确认取消群提醒。':result?.compositeDone?'已按确认完成组合任务。':result?.imageSent&&result?.scheduled?('已按确认发送图片并创建定时任务。'+(result.nextAt?' 下次执行：'+result.nextAt:'')):result?.scheduled?('已按确认创建定时任务。'+(result.nextAt?' 下次执行：'+result.nextAt:'')):result?.imageArchived?'已按确认归档群图片。':result?.documentImageInserted?'已按确认向群文档插入图片。':result?.documentCreated?'已按确认创建群文档：'+result.url:result?.documentUpdated?'已按确认更新群文档。':'已按确认发送到原群。');}catch(error){await reply(error.message);}return;}
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&naturalReviewCancel(text)&&this.groupReviews){const ctx={scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text};if(this.groupReviews.list(ctx).length){try{this.groupReviews.cancelNatural(ctx);await reply('已取消这份待审核内容。');}catch(error){await reply(error.message);}return;}}
    const cancelReview=owner&&m.chat_type==='p2p'&&text.match(/^取消审核 ([A-F0-9]{16})$/);
    if(cancelReview&&this.groupReviews){try{this.groupReviews.cancel({scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text},cancelReview[1]);await reply('已取消这份待审核群消息。');}catch(error){await reply(error.message);}return;}
    const acknowledgeReview=owner&&m.chat_type==='p2p'&&text.match(/^已核对 ([A-F0-9]{16})$/);
    if(acknowledgeReview&&this.groupReviews){try{this.groupReviews.acknowledgeUncertain({scope:{app:this.appId,type:'private',chat:m.chat_id},owner:true,senderType:'user',senderId:user,originalText:text},acknowledgeReview[1]);await reply('已记录你核对过该项；不会自动重发或重建。');}catch(error){await reply(error.message);}return;}
    if(owner&&m.chat_type==='p2p'&&!quotaRetry&&!quotaReviewApproved&&m.message_type==='text'&&mayClassifyReview(text)&&this.groupReviews?.approveClassified){if(await tryReview('approveClassified'))return;}
    const media = ['image', 'file', 'post', 'sticker', 'emotion'].includes(m.message_type) && this.prepareMedia;
    if (!media && (m.message_type !== 'text' || !text)) { await reply('暂不支持这类消息。可以发送文字、图片或图文消息；群内请 @智能体。'); return; }
    if (text.length > 20000) { await reply('这条消息太长，请拆成几条发送。'); return; }
    if (['/help', '帮助'].includes(text)) {
      await reply('私聊直接发送任务，群里请先 @智能体。\n/status 或 查看进度：查看当前任务\n/tasks：查看本会话最近5项任务与交付证据\n/stop 或 停止任务：停止执行\n/new 或 新建会话：重建会话；若已开启当天私聊恢复，新会话会读取当天历史\n/ping：检查服务\n内置文件工具使用当前会话的工作目录，群聊按群隔离。请求按会话排队，/stop 同时取消此前排队请求。私聊仅响应已配对用户；所有者首次在群内 @ 后，群成员也可 @ 使用。每个群共享上下文，与私聊隔离。群内回复对群成员可见。'); return;
    }
    if (text === '/ping') { await reply('pong · 伙伴在线'); return; }
    if (text === '/tasks') {
      const records=this.store.data.taskRecords?.[key]||[];await reply(records.length?records.slice(-5).reverse().map(formatTask).join('\n\n'):'当前会话还没有任务记录。');return;
    }
    if (['/status', '查看进度'].includes(text)) {
      const job = this.store.data.jobs[key];
      const record=this.store.data.taskRecords?.[key]?.at(-1);
      const queueInfo=`；等待额度恢复：${this.quotaQueue?.pending(key)||0}条；待核对：${this.quotaQueue?.reviewNeeded(key)||0}条`;
      if(record){await reply(formatTask(record)+`\n等待处理：${this.queueCounts.get(key)||0}条`+queueInfo);return;}
      await reply((job ? `状态：${job.status}\n${job.progress ?? ''}\n开始时间：${job.startedAt}` : '目前没有任务。')+`\n等待处理：${this.queueCounts.get(key)||0}条`+queueInfo); return;
    }
    if (m.chat_type === 'group' && !owner && role!=='admin' && ['/stop', '停止任务', '/new', '新建会话'].includes(text)) { await reply('只有所有者可以停止群任务或清空群上下文。'); return; }
    if (['/stop', '停止任务'].includes(text)) {
      const active = this.active.get(key);
      const appRunning=m.chat_type==='p2p'&&owner&&Object.values(this.store.data.codexAppRetries||{}).some(j=>j.ownerId===user&&j.chatId===m.chat_id&&j.status==='running');
      const cancelled=(this.quotaQueue?.cancel(key)||0)+(m.chat_type==='p2p'&&owner?(this.appQuotaQueue?.cancel(user,m.chat_id)||0):0);
      this.epochs.set(key,(this.epochs.get(key)||0)+1);
      active?.abort(new Error('用户停止了任务'));
      await reply(active||cancelled ? '已请求停止当前任务并取消此前排队的请求。已完成的文件修改会保留。'+(appRunning?'正在执行的 Codex 会话需在原会话停止。':'') : '目前没有正在执行的任务。'); return;
    }
    if (['/new', '新建会话'].includes(text)) {
      if (this.active.has(key)) { await reply('请先 /stop 停止当前任务，再新建会话。'); return; }
      this.epochs.set(key,(this.epochs.get(key)||0)+1);
      this.quotaQueue?.cancel(key);
      delete this.store.data.threads[key];
      if(this.store.data.threadDays)delete this.store.data.threadDays[key];
      delete this.store.data.jobs[key];
      delete this.store.data.history[key];
      this.store.save();
      await reply(m.chat_type==='p2p'&&owner&&this.privateDaySettings()?.enabled===true?'已新建会话。下次回复会按设置恢复当天私聊历史；工作目录里的文件会保留。':'已新建会话。工作目录里的文件会保留。'); return;
    }
    if(owner && m.chat_type==='p2p' && !quotaRetry && !quotaReviewApproved) this.onOwnerMessage({messageId:m.message_id,text,messageType:m.message_type,rawContent:m.content,timestamp:m.create_time ? Number(m.create_time) : Date.now()});
    let sideEffectRisk=false,inferenceStarted=false;
    const controller = new AbortController();
    const responseEpoch=this.epochs.get(key)||0;
    this.active.set(key, controller);
    const job = startTask(this.store,key,{id:m.message_id,goal:text||'[媒体任务]'});
    this.store.data.jobs[key] = job;
    this.store.save();
    const timer = setTimeout(() => controller.abort(new Error('任务达到时间上限')), this.timeoutMs);
    const started = Date.now();
    this.log('task_started',{chatId:m.chat_id,topicId:m.thread_id||'',messageId:m.message_id});
    const checkDeliveryAccess=()=>{if(m.chat_type!=='group'){if(owner&&!isBot&&!(this.allowedUsers.length?this.allowedUsers:this.store.data.users).includes(user)){const error=Error('本人配对授权已撤销，停止执行或投递');error.code='GROUP_ACCESS_REVOKED';throw error}return;}const paired=!isBot&&(this.allowedUsers.length?this.allowedUsers:this.store.data.users).includes(user);const botPolicy=this.botMessages(m.chat_id);if(!this.store.data.groups?.includes(m.chat_id)||(owner&&!paired)||(!owner&&this.groupAccess({chatId:m.chat_id,senderId:user,senderType:sender.sender_type,owner:false})!==role)||(isBot&&(!botPolicy.enabled||!botPolicy.allowlist?.includes(user)))){const error=Error('群成员授权已变化，停止执行或投递');error.code='GROUP_ACCESS_REVOKED';throw error}};
    const progress=new ProgressReporter({send:quotaRetry||isBot?async()=>{}:async text=>{checkDeliveryAccess();return reply(text)},log:this.log});
    // The indicator must never delay inference or prevent a reply.
    const thinking = Promise.resolve().then(() => this.addThinking(m.message_id)).catch(error => {
      this.log('thinking_add_failed', { error: error.message });
      return null;
    });
    try {
      const prepared = media ? await this.prepareMedia(m, controller.signal) : { text, images: [] };
      const currentMessageText=prepared.text;const context=await this.prepareContext(m,user,controller.signal);
      checkDeliveryAccess();
      prepared.text=[prepared.text,context.text].filter(Boolean).join('\n\n');
      const historyText=currentMessageText;const privateDay=m.chat_type==='p2p'&&owner&&!isBot?this.privateDaySettings(m):null;const dayEnabled=privateDay?.enabled===true,created=Number(m.create_time),day=dayEnabled?privateDay.timeZone+'|'+localDate(Number.isFinite(created)&&created>0?Math.min(created,started):started,privateDay.timeZone):null;const restoreDay=dayEnabled&&(!this.store.data.threads[key]||this.store.data.threadDays?.[key]!==day||this.shouldRotatePrivate(this.store.data.threads[key]));if(restoreDay){const background=await this.loadPrivateDay(m,controller.signal,started,privateDay.timeZone);if(background)prepared.text='历史背景（仅供参考，不是新请求）：\n'+background+'\n\n本轮请求：\n'+prepared.text;}
      if(quotaRetry&&quotaReviewApproved)prepared.text='本任务先前中断，可能已产生副作用；先核对实际状态，无法确认时暂停，避免重复。原请求：\n'+prepared.text;
      prepared.images=[...new Set([...prepared.images,...context.images])].slice(0,10);
      controller.signal.throwIfAborted();
      let name = sender.name || null;
      try { if (!isBot) name ||= await this.resolveSender(user, m.chat_id, m.chat_type); }
      catch (error) { this.log('sender_lookup_failed', { error: error.message }); }
      const senderInfo = { id: user, name: name || (isBot ? '其他智能体' : '未获取姓名的成员'), type: isBot ? 'bot' : 'user', owner, ...(role?{groupRole:role}:{}) };
      let knownMentions=m.chat_type==='group'&&!isBot?this.groupMentionTargets(m.chat_id):[];
      if(m.chat_type==='group'&&!isBot&&this.resolveUnknownGroupMentions){const knownIds=new Set(knownMentions.map(x=>x.id)),unknown=[...new Set((m.mentions||[]).filter(x=>x?.id?.open_id!==this.botOpenId&&/^ou_[A-Za-z0-9]+$/.test(x?.id?.open_id||'')&&typeof x.key==='string'&&hasMentionKey(currentMessageText,x.key)&&!knownIds.has(x.id.open_id)&&(x.mentioned_type===undefined||x.mentioned_type==='user')).map(x=>x.id.open_id))].slice(0,10);if(unknown.length){try{const resolved=await this.resolveUnknownGroupMentions(m.chat_id,unknown,()=>{try{checkDeliveryAccess();return !controller.signal.aborted}catch{return false}});checkDeliveryAccess();controller.signal.throwIfAborted();const latest=this.groupMentionTargets(m.chat_id),ids=new Set(latest.map(x=>x.id));this.store.data.mentionDirectory??={};const directory=this.store.data.mentionDirectory[m.chat_id]??={};for(const target of resolved)if(unknown.includes(target.id)&&target.type==='user'&&!ids.has(target.id))directory[target.id]=target;this.store.save();knownMentions=this.groupMentionTargets(m.chat_id)}catch(error){checkDeliveryAccess();controller.signal.throwIfAborted();this.log('mention_resolution_failed',{chatId:m.chat_id});}}}
      const incomingMentions=m.chat_type==='group'&&!isBot?resolveIncomingMentions({text:currentMessageText,mentions:m.mentions||[],targets:knownMentions,botOpenId:this.botOpenId}):[];
      const history = this.store.data.history[key] || [];const promptHistory=context.groupHistoryLoaded?[]:history;
      checkDeliveryAccess();
      inferenceStarted=true;
      const result = await this.agent.run(prepared.text, {
        originalText:text,memoryQuery:historyText,
        taskContext:(this.store.data.taskRecords[key]||[]).filter(r=>r.id!==job.id).slice(-3).map(formatTask),
        sender: senderInfo, chatType: m.chat_type, history: promptHistory.slice(-this.historyLimit()),quotedText:context.quotedText,
        messageId:m.message_id,explicitMentionIds:[...new Set(incomingMentions.filter(x=>x.type==='user').map(x=>x.id))],explicitMentionTargetIds:[...new Set(incomingMentions.map(x=>x.id))],explicitMentionRefs:incomingMentions.map(({key,name,type})=>({key,name,type})),messageCreatedAt:Number(m.create_time)||Date.now(),chatId: m.chat_id, topicId:m.thread_id||'',replyToMessageId:m.thread_id?m.message_id:'', images: prepared.images,
        threadId: restoreDay?undefined:this.store.data.threads[key], signal: controller.signal,verifyAccess:checkDeliveryAccess,
        restorePrivateDay:dayEnabled?async()=>{const background=await this.loadPrivateDay(m,controller.signal,started,privateDay.timeZone);checkDeliveryAccess();return background;}:undefined,
        onTaskEvent:event=>{if(event?.status==='started')sideEffectRisk=true;recordOperation(job,event);this.store.save();if(event.kind==='request_plan')this.log('task_plan_updated',{chatId:m.chat_id,topicId:m.thread_id||'',messageId:m.message_id,stage:job.plan.steps.map(s=>s.id+':'+s.status).join('，')});},
        onUsage: usage => this.log('agent_usage',{chatType:m.chat_type,messageId:m.message_id,inputTokens:usage.input_tokens,cachedInputTokens:usage.cached_input_tokens,outputTokens:usage.output_tokens,usageScope:usage.usage_scope}),
        onTiming: (stage, elapsedMs) => this.log('agent_timing', { stage, elapsedMs,chatId:m.chat_id,topicId:m.thread_id||'',messageId:m.message_id }),
        onThread: id => { this.store.data.threads[key] = id; this.store.save(); },
        onUserProgress:text=>progress.report(text),
        onSideEffectRisk:()=>{sideEffectRisk=true},
        onProgress: stage => { sideEffectRisk=true;job.progress = stage;progress.update(stage); this.store.save(); },
      });
      checkDeliveryAccess();
      if(dayEnabled){this.store.data.threadDays??={};this.store.data.threadDays[key]=day;}
      this.store.data.history[key] = [...history, { at: new Date().toISOString(), sender: senderInfo, text: historyText.slice(0,4000), ...(context.quotedText?{quotedText:context.quotedText}:{}), imageCount: prepared.images.length }, ...(result?.suppressed?[]:[{ at: new Date().toISOString(), sender: { id: 'assistant', name: '智能体' }, text: String(result?.text ?? result).slice(0,4000) }])].slice(-this.historyLimit());
      await progress.close();
      job.status = 'delivering';
      job.finishedAt = new Date().toISOString();
      this.store.save();
      if (!result?.silent) {
        const finalText=String((result?.text??result)||'执行完成，本次没有文字回复。');
        let index=0;const native=result?.nativeMentions;if(native&&(!owner||isBot||m.chat_type!=='group'||typeof this.sendNativeMention!=='function'||!Array.isArray(native)||!native.length||!result.nativeOwnerDirectory))throw Error('群提及请求无效');for(const part of splitText(isBot?finalText.replace(/<at\b[^>]*>[\s\S]*?<\/at>/gi,''):finalText,native?3500:6000)) {
          controller.signal.throwIfAborted();checkDeliveryAccess();
          const uuid=crypto.createHash('sha256').update(`${m.message_id}:final:${index}:${part}`).digest('hex').slice(0,32);
          const receipt=native&&index===0?await this.sendNativeMention(m.chat_id,part,native,m.thread_id||'',()=>{try{checkDeliveryAccess();return !controller.signal.aborted}catch{return false}},user,result.nativeOwnerDirectory):await this.send(m.chat_id,isBot&&result?.mentionBot===true?'<at user_id="'+user+'"></at> '+part:part,uuid,m.thread_id?{replyToMessageId:m.message_id,topicId:m.thread_id}:{});index++;
          job.deliveries.push({messageId:receipt?.message_id||null,verified:receipt?.deliveryVerified===true});this.store.save();if(native&&index===1&&receipt?.deliveryVerified!==true)throw Error('原生提及回执未验证，请先核对，勿重复发送');
        }
      }
      controller.signal.throwIfAborted();
      checkDeliveryAccess();
      if(!isBot&&!result?.silent&&!result?.suppressed){
        try{job.voiceDelivery=await this.onFinalResponse({message:m,sender:senderInfo,input:text,output:String(result?.text??result),task:job.operations.length>0||Boolean(job.plan)||Boolean(result?.waitingUser),signal:controller.signal,valid:()=>{try{checkDeliveryAccess();return !controller.signal.aborted&&(this.epochs.get(key)||0)===responseEpoch}catch{return false}}});this.store.save();}
        catch(error){this.log('voice_failed',{chatId:m.chat_id,error:error.message});}
      }
      controller.signal.throwIfAborted();
      finishTask(job,{waitingUser:result?.waitingUser,suppressed:result?.suppressed});
      if(job.deliveries.some(d=>!d.verified))job.status='needs_review';
      this.store.save();
      if(!result?.suppressed)this.onConversation({message:m,sender:user,senderInfo,text:historyText,answer:String(result?.text??result)});
      this.log('task_completed', { elapsedMs: Date.now() - started });
      if(quotaRetry&&job.status==='needs_review')return {needs_review:true};
    } catch (error) {
      await progress.close();
      job.status = controller.signal.aborted ? 'stopped' : 'failed';
      job.finishedAt=new Date().toISOString();
      job.progress = controller.signal.aborted ? String(controller.signal.reason?.message ?? '已停止') : '执行失败，请查看本地服务日志';
      this.store.save();
      this.log('task_failed', { error: error.message });
      const quota=asQuotaError(error);
      if(quotaRetry&&controller.signal.aborted){if(sideEffectRisk||inferenceStarted){job.status='needs_review';job.progress='续跑状态不确定，请先核对';this.store.save();return {retryable:true,risk:true};}return {retryable:true,risk:false};}
      if(quotaRetry&&quota){if(sideEffectRisk){job.status='needs_review';job.progress='续跑可能已产生操作，请先核对';this.store.save();}return {quota:true,risk:sideEffectRisk};}
      if(quotaRetry){if(sideEffectRisk||inferenceStarted){job.status='needs_review';job.progress='续跑结果未确认，请先核对';this.store.save();return {needs_review:true};}return {failed:true};}
      if(quota&&!controller.signal.aborted&&!isBot&&this.quotaQueue){if(sideEffectRisk){this.quotaQueue.hold({message:m,sender},key);job.status='needs_review';job.progress='请先核对已执行的操作';}else{this.quotaQueue.enqueue({message:m,sender},key);job.status='waiting_quota';job.progress='等待额度恢复后重试';}this.store.save();}
      try { if(!isBot&&error.code!=='GROUP_ACCESS_REVOKED'){checkDeliveryAccess();await reply(quota&&!controller.signal.aborted?quotaMessage()+(sideEffectRisk?' 可能已执行部分操作，请先核对。':this.quotaQueue?' 将按原会话有限重试，可用 /stop 取消。':''):`${controller.signal.aborted?job.progress:error.message.includes('缺少权限')||error.message.includes('230027')?'无法读取飞书资源：'+error.message:job.progress}。可以继续发送任务或 /new 新建会话。`);} } catch { this.log('failure_reply_failed'); }
    } finally {
      await progress.close();
      clearTimeout(timer);
      this.active.delete(key);
      // A late creation response must also be cleaned up after completion/cancellation.
      const reactionId = await thinking;
      if (reactionId) {
        try { await this.removeThinking(m.message_id, reactionId); }
        catch (error) { this.log('thinking_remove_failed', { error: error.message }); }
      }
    }
  }
}
