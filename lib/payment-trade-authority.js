// Production provider trade IDs are globally exclusive across business books.
function validateTradeAuthority(data) {
 const seen=new Set();
 for(const book of [data.productionPayments,data.momentPayments])for(const o of Object.values(book?.orders||{})) {
  if(o.tradeNo===undefined)continue;
  if(seen.has(o.tradeNo))throw new Error('Production trade already claimed');
  seen.add(o.tradeNo);
 }
}
function assertTradeAvailable(data,tradeNo,id) {
 for(const book of [data.productionPayments,data.momentPayments])for(const o of Object.values(book?.orders||{}))if(o.id!==id&&o.tradeNo===tradeNo)throw new Error('Production trade already claimed');
}
module.exports={validateTradeAuthority,assertTradeAvailable};
