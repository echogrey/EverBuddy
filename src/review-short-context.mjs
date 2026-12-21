// A bare affirmative is meaningful only immediately after the verified preview.
export const shortReviewAffirmative=text=>/^(?:(?:好|好的|嗯|没问题)[，,\s]+)?(?:好|好的|可以|确认|对|同意)[。！!\s]*$/.test(String(text||'').trim());
export function isImmediateReviewReply(data,{chatId,sourceId,previewId,ownerId,botAppId}){
 if(!data||!Array.isArray(data.items)||data.items.length<2||![chatId,sourceId,previewId,ownerId,botAppId].every(x=>typeof x==='string'&&x))return false;
 const [current,previous]=data.items;if(current.message_id!==sourceId||previous.message_id!==previewId||current.chat_id!==chatId||previous.chat_id!==chatId||current.deleted||previous.deleted)return false;
 return current.sender?.id===ownerId&&current.sender?.sender_type==='user'&&previous.sender?.id===botAppId&&previous.sender?.sender_type==='app';
}
