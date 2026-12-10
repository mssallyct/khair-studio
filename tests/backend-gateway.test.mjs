import test from "node:test";
import assert from "node:assert/strict";
import { createGateway } from "../server/gateway.mjs";
import { createRewardWallet } from "../js/loyalty-v2.js";
import { hashPassword, verifyPassword, newSessionToken, tokenDigest } from "../server/credentials.mjs";
const now=new Date("2026-11-19T04:00:00Z"),origin="https://mssallyct.github.io";
const actor=username=>({id:`admin-${username}`,username,name:username,role:"admin",active:true});
function fixture(){
  const member={id:"m1",role:"member",name:"會員A",phone:"9123 4567",active:true,joined_date:"2026-01-01",created_at:"2025-01-01T00:00:00Z"};
  return {profiles:[member],catalog:[{id:"color",name:"染髮",price:600,kind:"service",active:true}],stylists:[{id:"sty-a",name:"髮型師",active:true}],assistants:[],sales:[],saleItems:[],stampLedger:[],referrals:[],appointments:[{id:"apt1",member_id:"m1",start_at:now.toISOString(),status:"pending",note:"聯絡 91234567"}],auditLog:[{id:"old",summary:"舊電話 9234 5678",created_at:now.toISOString()}],rewardWallets:{m1:createRewardWallet(member,now)}};
}
function harness(username="howood"){
  let data=fixture();let reads=0,writes=0;let queue=Promise.resolve();
  const repository={read:async()=>{reads++;return structuredClone(data);},transaction:fn=>{
    const job=queue.then(async()=>{const next=structuredClone(data);const result=await fn(next);data=next;writes++;return result;});queue=job.catch(()=>{});return job;
  }};
  const handler=createGateway({repository,authenticate:async request=>request.headers.get("authorization")==="Bearer test-session" ? actor(username) : null,allowedOrigins:[origin],clock:()=>now});
  const call=(path,body,options={})=>handler(new Request(`https://backend.test/api${path}`,{method:body?"POST":"GET",headers:{Origin:origin,Authorization:"Bearer test-session",...options.headers},...(body?{body:JSON.stringify(body)}:{})}));
  return {call,data:()=>data,counts:()=>({reads,writes}),replace:value=>data=value};
}

const newCustomerBooking=(overrides={})=>({requestId:'new-booking-request-001',newMember:{name:'新客人',phone:'61234567',birthday:null,email:''},serviceId:'color',stylistId:'sty-a',date:'2026-11-20',time:'11:00',status:'confirmed',note:'預約備註',...overrides});
function referralHarness(username='howood'){
 const h=harness(username),ref={id:'ref',role:'member',name:'介紹人',active:true,joined_date:'2026-01-01'};
 h.data().profiles.push(ref);h.data().rewardWallets.ref=createRewardWallet(ref,now);h.data().referrals.push({id:'rel',referrer_id:'ref',referred_member_id:'m1',awarded_at:null});
 h.data().catalog.push({id:'hair',kind:'service',name:'單剪',price:130,active:true},{id:'product',kind:'product',name:'產品',price:100,active:true});
 return h;
}
const referralSale=items=>({requestId:'first-referral-checkout-001',memberId:'m1',stylistId:'sty-a',items:items.map(([catalogId,unitPrice,quantity=1])=>({catalogId,unitPrice,quantity}))});

test('七位管理員首次消費滿600優先派一印，剪吹不足600派一次，純產品不派',async()=>{
 const cases=[[[['hair',130]],'hair_visit'],[[['hair',600]],'stamp'],[[['hair',100],['color',500]],'stamp'],[[['hair',100],['product',600]],'stamp'],[[['hair',100],['product',500]],'hair_visit'],[[['color',599.99]],'none'],[[['color',600]],'stamp'],[[['color',1800]],'stamp'],[[['product',800]],'none'],[[['hair',0],['product',800]],'none'],[[['hair',130,3]],'hair_visit']];
 for(const username of ['howood','sally','admin135','admin268','admin567','admin889','admin233'])for(const [lines,kind] of cases){
  const h=referralHarness(username),body=referralSale(lines);const response=await h.call('/sales',body);assert.equal(response.status,200);
  const w=h.data().rewardWallets.ref,ref=h.data().referrals[0];assert.equal(ref.reward_type,kind);assert.equal(w.stampProgress,kind==='stamp'?1:0);assert.equal(w.hairVisits,kind==='hair_visit'?1:0);assert.equal(ref.evaluated_by,`admin-${username}`);
  assert.equal(h.data().stampLedger.filter(s=>s.member_id==='ref').length,kind==='stamp'?1:0);
  const before=JSON.stringify(h.data());await h.call('/sales',body);assert.equal(JSON.stringify(h.data()),before);
  await h.call('/sales',{...referralSale([['color',600]]),requestId:'next-referral-checkout-002'});assert.deepEqual(h.data().rewardWallets.ref,w);
 }
});

test('介紹剪吹滿10發未用9折資格；介紹印花滿4及8照常發優惠',async()=>{
 const h=referralHarness('sally');h.data().rewardWallets.ref.hairVisits=9;h.data().rewardWallets.ref.stampProgress=2;
 assert.equal((await h.call('/sales',referralSale([['hair',130]]))).status,200);
 const w=h.data().rewardWallets.ref;assert.equal(w.hairVisits,0);assert.equal(w.stampProgress,2);assert.equal(w.coupons.length,1);assert.equal(w.coupons[0].kind,'hair10');assert.ok(!w.coupons[0].usedAt);
 const redeem={...referralSale([['hair',130]]),memberId:'ref',requestId:'referrer-redeem-checkout-001',couponId:w.coupons[0].id};const result=await(await h.call('/sales',redeem)).json();assert.equal(result.receipt.finalAmount,117);assert.equal(h.data().rewardWallets.ref.hairVisits,1);
 for(const progress of [3,7]){const x=referralHarness();x.data().rewardWallets.ref.stampProgress=progress;await x.call('/sales',referralSale([['color',600]]));const wallet=x.data().rewardWallets.ref;assert.equal(wallet.stampProgress,(progress+1)%8);assert.equal(wallet.coupons[0].kind,progress===3?'stamp4':'stamp8');}
});

test('舊獎賞不重算，有過往消費不補發，缺介紹人錢包或本人介紹全單回滾',async()=>{
 const h=referralHarness();h.data().referrals[0].awarded_at='2026-01-02T00:00:00Z';h.data().rewardWallets.ref.stampProgress=1;const oldRef=structuredClone(h.data().referrals[0]),oldWallet=structuredClone(h.data().rewardWallets.ref);
 await h.call('/sales',referralSale([['hair',130]]));assert.deepEqual(h.data().referrals[0],oldRef);assert.deepEqual(h.data().rewardWallets.ref,oldWallet);
 const prior=referralHarness();prior.data().sales.push({id:'old',member_id:'m1',final_amount:100});await prior.call('/sales',referralSale([['color',600]]));assert.equal(prior.data().rewardWallets.ref.stampProgress,0);assert.equal(prior.data().referrals[0].evaluation_reason,'prior_consumption');
 for(const self of [false,true]){const x=referralHarness();if(self)x.data().referrals[0].referrer_id='m1';else delete x.data().rewardWallets.ref;const before=JSON.stringify(x.data());assert.equal((await x.call('/sales',referralSale([['hair',130]]))).status,409);assert.equal(JSON.stringify(x.data()),before);}
});

test('並行首次消費及重試只發一次介紹獎賞',async()=>{
 const h=referralHarness(),body=referralSale([['hair',130]]);
 const results=await Promise.all([h.call('/sales',body),h.call('/sales',body),h.call('/sales',{...body,requestId:'another-referral-sale-002'})]);assert.ok(results.every(r=>r.status===200));assert.equal(h.data().rewardWallets.ref.hairVisits,1);assert.equal(h.data().sales.length,2);
});

test('介紹門檻使用優惠後實收，原價600即時用印花後不足600不發',async()=>{
 const h=referralHarness(),body=referralSale([['color',600]]);h.data().rewardWallets.m1.stampProgress=3;body.couponId=`${body.requestId}-stamp4-1`;
 const response=await h.call('/sales',body);assert.equal(response.status,200);assert.equal((await response.json()).receipt.finalAmount,540);assert.equal(h.data().referrals[0].reward_type,'none');assert.equal(h.data().rewardWallets.ref.stampProgress,0);
});
test('所有管理員到期提醒包含第15至30天，但不包含第31天，電話仍只在提醒開放',async()=>{
 for(const username of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
  const h=harness(username),m=h.data().profiles[0];m.name='';
  for(const [joined,days,included] of [['2025-12-04',15,true],['2025-12-19',30,true],['2025-12-20',31,false]]){
   m.joined_date=joined;h.data().rewardWallets.m1=createRewardWallet(m,now);h.data().rewardWallets.m1.stampProgress=2;const before=JSON.stringify(h.data());
   const notices=await(await h.call('/expiry-notices')).json();assert.equal(notices.length,included?1:0);
   if(included){assert.equal(notices[0].daysRemaining,days);assert.equal(notices[0].displayName,'未填姓名會員 · 9123 4567');}
   assert.deepEqual((await(await h.call('/home')).json()).expiry,notices);
   assert.equal((await(await h.call('/members')).text()).includes('9123'),username==='howood');assert.equal(JSON.stringify(h.data()),before);
  }
 }
});
test('所有管理員可在新客預約登記介紹人；預約不發印花，重試不重複關係',async()=>{
 for(const username of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
  const h=harness(username);h.data().catalog[0].duration_minutes=60;
  const input=newCustomerBooking();input.newMember.referrerId='m1';
  const response=await h.call('/actions/createAppointment',{args:[input]});assert.equal(response.status,200);const result=await response.json();
  assert.equal(h.data().referrals.length,1);const ref=h.data().referrals[0];assert.equal(ref.referrer_id,'m1');assert.equal(ref.referred_member_id,result.memberId);assert.equal(ref.awarded_at,null);assert.equal(ref.created_by,`admin-${username}`);
  assert.equal(h.data().rewardWallets.m1.stampProgress,0);assert.equal(h.data().stampLedger.length,0);assert.ok(h.data().auditLog.some(r=>r.action==='referral.created' && r.actor_id===ref.created_by));
  const before=JSON.stringify(h.data());assert.deepEqual(await(await h.call('/actions/createAppointment',{args:[input]})).json(),result);assert.equal(JSON.stringify(h.data()),before);
  assert.equal((await h.call('/actions/createAppointment',{args:[{...input,newMember:{...input.newMember,referrerId:null}}]})).status,409);assert.equal(JSON.stringify(h.data()),before);
 }
});

test('新客第一次純產品不發介紹獎賞，之後服務亦不補發',async()=>{
 const h=harness('sally');h.data().catalog[0].duration_minutes=60;h.data().catalog.push({id:'product',kind:'product',name:'產品',price:100,active:true});
 const input=newCustomerBooking();input.newMember.referrerId='m1';const result=await(await h.call('/actions/createAppointment',{args:[input]})).json();
 const sale={requestId:'referral-product-sale-001',memberId:result.memberId,stylistId:'sty-a',items:[{catalogId:'product',quantity:1,unitPrice:100}]};
 assert.equal((await h.call('/sales',sale)).status,200);assert.equal(h.data().referrals[0].awarded_at,null);assert.equal(h.data().rewardWallets.m1.stampProgress,0);
 const service={...sale,requestId:'referral-service-sale-002',items:[{catalogId:'color',quantity:1,unitPrice:600}]};assert.equal((await h.call('/sales',service)).status,200);assert.equal(h.data().referrals[0].awarded_at,null);assert.equal(h.data().rewardWallets.m1.stampProgress,0);
 assert.equal((await h.call('/sales',service)).status,200);assert.equal((await h.call('/sales',{...service,requestId:'referral-service-sale-003'})).status,200);assert.equal(h.data().rewardWallets.m1.stampProgress,0);assert.equal(h.data().stampLedger.filter(s=>s.type==='referral').length,0);
});

test('介紹人無效或預約失敗，會員、介紹關係及預約全部回滾',async()=>{
 for(const referrerId of ['missing','disabled','admin-howood']){
  const h=harness();h.data().catalog[0].duration_minutes=60;h.data().profiles.push({id:'disabled',role:'member',active:false},{id:'admin-howood',role:'admin',active:true});
  const before=JSON.stringify(h.data()),input=newCustomerBooking();input.newMember.referrerId=referrerId;
  assert.equal((await h.call('/actions/createAppointment',{args:[input]})).status,400);assert.equal(JSON.stringify(h.data()),before);
 }
 const h=harness();h.data().catalog[0].duration_minutes=60;const before=JSON.stringify(h.data()),input=newCustomerBooking({stylistId:'missing'});input.newMember.referrerId='m1';assert.ok((await h.call('/actions/createAppointment',{args:[input]})).status>=400);assert.equal(JSON.stringify(h.data()),before);
});

test('七個管理員新客預約原子建立會員、零起始優惠及預約，按香港建立日入會',async()=>{
 for(const username of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
  const h=harness(username);h.data().catalog[0].duration_minutes=60;
  const old=structuredClone(h.data().profiles[0]);
  const input=newCustomerBooking({newMember:{name:'新客人',phone:'+852 6123 4567',birthday:'11',email:''},adminId:'admin-howood'});
  const response=await h.call('/actions/createAppointment',{args:[input]});assert.equal(response.status,200);const result=await response.json();
  assert.equal(result.memberCreated,true);assert.ok(!JSON.stringify(result).includes('6123'));
  const m=h.data().profiles.find(m=>m.id===result.memberId),a=h.data().appointments.find(a=>a.id===result.id),w=h.data().rewardWallets[m.id];
  assert.equal(m.joined_date,'2026-11-19');assert.equal(m.birthday,'11');assert.equal(m.email,'');assert.equal(m.created_by,`admin-${username}`);assert.equal(a.created_by,m.created_by);assert.equal(a.member_id,m.id);assert.equal(a.status,'confirmed');
  assert.equal(w.stampProgress,0);assert.equal(w.hairVisits,0);assert.equal(w.coupons.length,0);assert.equal(h.data().sales.length,0);
  assert.ok(h.data().auditLog.some(a=>a.action==='member.created' && a.actor_id===m.created_by));assert.ok(h.data().auditLog.some(a=>a.action==='appointment.created' && a.actor_id===m.created_by));assert.deepEqual(h.data().profiles[0],old);
  const saved=JSON.stringify(h.data());assert.deepEqual(await(await h.call('/actions/createAppointment',{args:[input]})).json(),result);assert.equal(JSON.stringify(h.data()),saved);
  assert.equal((await h.call('/actions/createAppointment',{args:[{...input,time:'12:00'}]})).status,409);assert.equal(JSON.stringify(h.data()),saved);
 }
});

test('新客預約重複電話、無效資料及時段衝突完全不留下會員或預約',async()=>{
 const cases=[
  {newMember:{name:'客人',phone:'+852 9123 4567'}},
  {newMember:{name:'客人',phone:'123'}},{newMember:{name:'',phone:'61234567'}},
  {newMember:{name:'客人',phone:'61234567',birthday:'02-30'}},
  {newMember:{name:'客人',phone:'61234567',email:'invalid'}},
  {serviceId:'missing'},{stylistId:'missing'},{date:'2026-02-30'},{date:'2026-11-18'},{time:'21:00'},{status:'completed'},{requestId:''},{memberId:'m1'}
 ];
 for(const changes of cases){const h=harness('admin135');h.data().catalog[0].duration_minutes=60;const before=JSON.stringify(h.data());const r=await h.call('/actions/createAppointment',{args:[newCustomerBooking(changes)]});assert.ok(r.status>=400);assert.equal(JSON.stringify(h.data()),before);assert.equal(h.counts().writes,0);}
 const h=harness('sally');h.data().catalog[0].duration_minutes=60;
 h.data().appointments[0]={...h.data().appointments[0],stylist_id:'sty-a',start_at:'2026-11-20T11:00:00+08:00',end_at:'2026-11-20T12:00:00+08:00'};
 const before=JSON.stringify(h.data());assert.ok((await h.call('/actions/createAppointment',{args:[newCustomerBooking()]})).status>=400);assert.equal(JSON.stringify(h.data()),before);
 assert.equal((await h.call('/actions/createAppointment',{args:[newCustomerBooking()]},{headers:{Authorization:''}})).status,401);
});

test('並行新客預約不會重複入會或重複預約',async()=>{
 const h=harness('admin268');h.data().catalog[0].duration_minutes=60;
 const input=newCustomerBooking();const responses=await Promise.all([h.call('/actions/createAppointment',{args:[input]}),h.call('/actions/createAppointment',{args:[input]})]);
 assert.ok(responses.every(r=>r.status===200));assert.deepEqual(await responses[0].json(),await responses[1].json());assert.equal(h.data().profiles.length,2);assert.equal(h.data().appointments.length,2);
 const conflict=await h.call('/actions/createAppointment',{args:[newCustomerBooking({requestId:'other-booking-request-002',time:'12:00'})]});assert.equal(conflict.status,409);assert.equal(h.data().profiles.length,2);
});

test("取消預約後，過時確認不會復原舊預約或撞到替代預約", async () => {
  const h = harness("sally");
  h.data().catalog[0].duration_minutes = 60;
  const slot = { memberId: "m1", stylistId: "sty-a", serviceId: "color", date: "2026-11-20", time: "11:00" };
  const book = async () => {
    const response = await h.call("/actions/createAppointment", { args: [slot] });
    assert.equal(response.status, 200);
    return (await response.json()).id;
  };
  const update = (id, status) => h.call("/actions/updateAppointmentStatus", { args: [id, status] });

  const oldId = await book();
  assert.equal((await update(oldId, "cancelled")).status, 200);
  const newId = await book();

  const saved = structuredClone(h.data());
  const staleConfirmation = await update(oldId, "confirmed");
  assert.equal(staleConfirmation.status, 409);
  assert.match((await staleConfirmation.json()).error, /預約狀態已變更/);
  assert.deepEqual(h.data(), saved);

  assert.equal((await update(newId, "confirmed")).status, 200);
  const confirmed = structuredClone(h.data());
  assert.equal((await update(newId, "confirmed")).status, 200);
  assert.deepEqual(h.data(), confirmed);
  assert.equal((await update(newId, "pending")).status, 409);
});

test("預約轉為確認前會檢查已存在的重疊時段，首尾相接仍可確認", async () => {
  const h = harness("sally");
  const pending = h.data().appointments[0];
  Object.assign(pending, { stylist_id: "sty-a", start_at: "2026-11-20T11:00:00+08:00", end_at: "2026-11-20T12:00:00+08:00" });
  h.data().appointments.push({
    ...pending, id: "previous-booking", status: "confirmed",
    start_at: "2026-11-20T11:30:00+08:00", end_at: "2026-11-20T12:30:00+08:00"
  });
  const confirm = () => h.call("/actions/updateAppointmentStatus", { args: [pending.id, "confirmed"] });

  const saved = structuredClone(h.data());
  const conflict = await confirm();
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /所選時段已有預約/);
  assert.deepEqual(h.data(), saved);

  const adjacent = h.data().appointments.find(item => item.id === "previous-booking");
  adjacent.start_at = "2026-11-20T12:00:00+08:00";
  assert.equal((await confirm()).status, 200);
  assert.equal(h.data().appointments.find(item => item.id === pending.id).status, "confirmed");
});

test('無姓名到期提醒獨立開放電話，其他頁及匯出仍按原權限',async()=>{
 for(const name of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
  const h=harness(name),m=h.data().profiles[0];m.name=' ';m.joined_date='2025-11-29';h.data().rewardWallets.m1=createRewardWallet(m,now);h.data().rewardWallets.m1.stampProgress=2;
  const before=JSON.stringify(h.data()),home=await(await h.call('/home')).json();
  const notices=await(await h.call('/expiry-notices')).json();assert.equal(notices[0].displayName,'未填姓名會員 · 9123 4567');assert.equal(Object.hasOwn(notices[0],'phone'),false);
  assert.equal(home.expiry[0].displayName,'未填姓名會員 · 9123 4567');
  assert.equal((await(await h.call('/members')).text()).includes('9123'),name==='howood');
  assert.equal((await(await h.call('/members/search',{query:'91234567'})).text()).includes('9123'),name==='howood');
  if(['howood','sally'].includes(name))assert.equal((await(await h.call('/export')).text()).includes('9123'),name==='howood');
  assert.equal((await h.call('/expiry-notices',null,{headers:{Authorization:''}})).status,401);
  assert.equal(JSON.stringify(h.data()),before);
 }
});

test('提醒不能查到非到期會員電話，具姓名者不附電話，資料不被改寫',async()=>{
 const h=harness('sally'),m=h.data().profiles[0];m.name='';
 assert.deepEqual(await(await h.call('/expiry-notices?memberId=m1')).json(),[]);
 m.joined_date='2025-11-29';h.data().rewardWallets.m1=createRewardWallet(m,now);h.data().rewardWallets.m1.stampProgress=2;m.name='有姓名';
 const notices=await(await h.call('/expiry-notices')).json();assert.equal(notices[0].displayName,'有姓名');assert.ok(!JSON.stringify(notices).includes('9123'));
});

test('所有管理員到期提醒識別舊電話姓名；其他回覆及原始資料不變',async()=>{
 for(const username of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
  const h=harness(username),m=h.data().profiles[0];m.joined_date='2025-11-29';h.data().rewardWallets.m1=createRewardWallet(m,now);h.data().rewardWallets.m1.stampProgress=2;
  for(const name of ['91234567','9123 4567','+852 9123-4567','９１２３４５６７']){
   m.name=name;const before=JSON.stringify(h.data());
   const notices=await(await h.call('/query/expiry-notices',{})).json();assert.equal(notices[0].displayName,'未填姓名會員 · 9123 4567');
   const home=await(await h.call('/home')).json();assert.deepEqual(home.expiry,notices);assert.equal(Object.hasOwn(home,'revenue'),['howood','sally'].includes(username));
   const members=await(await h.call('/members')).json();assert.equal(Object.hasOwn(members[0],'phone'),username==='howood');
   if(username!=='howood' && name!=='９１２３４５６７')assert.equal(members[0].name,'[電話已隱藏]');
   assert.equal(JSON.stringify(h.data()),before);assert.equal(h.counts().writes,0);
  }
  m.name='會員A 91234567';assert.equal((await(await h.call('/expiry-notices')).json())[0].displayName,username==='howood' ? m.name : '會員A [電話已隱藏]');
  m.name='91234567';m.phone='';assert.equal((await(await h.call('/expiry-notices')).json())[0].displayName,'未填姓名會員 · 91234567');
  m.name='';assert.equal((await(await h.call('/expiry-notices')).json())[0].displayName,'未填姓名會員');
 }
});

test('backend stores month-only and full birthdays without inventing or rewriting old dates',async()=>{
  const h=harness(),before=JSON.stringify(h.data().profiles[0]);
  for(const [birthday,phone] of [['11','21234567'],['02-29','21234568'],[null,'21234569']]){
    const response=await h.call('/members',{name:'月份測試',phone,birthday,joinedDate:'2026-11-01'});
    assert.equal(response.status,200);assert.equal(h.data().profiles.at(-1).birthday,birthday);
  }
  assert.equal(JSON.stringify(h.data().profiles[0]),before);
  const count=h.data().profiles.length;
  assert.equal((await h.call('/members',{name:'invalid',phone:'21234560',birthday:'13',joinedDate:'2026-11-01'})).status,400);
  assert.equal(h.data().profiles.length,count);
});

test('所有管理員可按電話搜尋，只有Howood的結果包含電話；搜尋不更改資料',async()=>{
  for(const name of ['howood','sally','admin135','admin268','admin567','admin889','admin233']){
    const h=harness(name),before=JSON.stringify(h.data());
    const response=await h.call('/members/search',{query:'+852 9123 4567'});assert.equal(response.status,200);
    const rows=await response.json();assert.equal(rows.length,1);assert.equal(rows[0].id,'m1');
    assert.equal(Object.hasOwn(rows[0],'phone'),name==='howood');
    assert.deepEqual(await (await h.call('/members/search',{query:'91'})).json(),[]);
    assert.equal((await h.call('/members/search',{query:'91234567'},{headers:{Authorization:''}})).status,401);
    assert.equal(JSON.stringify(h.data()),before);assert.equal(h.counts().writes,0);
  }
});

test("缺少後端設定一律503、不退回本機資料；無登入401、未授權來源403",async()=>{
  const offline=createGateway();assert.equal((await offline(new Request("https://backend.test/api/members"))).status,503);
  const h=harness();assert.equal((await h.call("/members",null,{headers:{Authorization:""}})).status,401);
  assert.equal((await h.call("/members",null,{headers:{Origin:"https://evil.test"}})).status,403);
  assert.deepEqual(h.counts(),{reads:0,writes:0});
});

test("Sally API及匯出無電話；Howood可見；新管理員直呼敏感API亦被拒",async()=>{
  for(const username of ["sally","howood","admin135","admin268","admin567","admin889","admin233"]){
    const h=harness(username);const result=await h.call("/members");assert.equal(result.status,200);
    const text=await result.text();assert.equal(text.includes("9123"),username==="howood");
    if(username.startsWith("admin")){
      for(const route of ["/settings","/audit","/export"])assert.equal((await h.call(route)).status,403);
      const home=await (await h.call("/home")).json();assert.deepEqual(Object.keys(home),["pending","today","expiry"]);assert.deepEqual(home.expiry,[]);assert.ok(!JSON.stringify(home).includes("9123"));
      assert.equal((await h.call("/members/joined-date",{memberId:"m1",joinedDate:"2026-02-01",username:"howood",role:"admin"})).status,403);
    }else{
      const exportText=await (await h.call("/export")).text();assert.equal(exportText.includes("9123"),username==="howood");assert.equal(exportText.includes("9234"),username==="howood");
    }
  }
});

test("單價及分類由正式項目決定，記實際操作者、重複提交只收一次",async()=>{
  const h=harness("admin135"),body={requestId:"checkout-request-001",memberId:"m1",stylistId:"sty-a",adminId:"admin-howood",items:[{catalogId:"color",quantity:1,unitPrice:600,name:"單剪",reward_group:"hair_visit"}]};
  const results=await Promise.all([h.call("/sales",body),h.call("/sales",body)]);
  for(const response of results){assert.equal(response.status,200);const json=await response.json();assert.equal(json.receipt.finalAmount,600);assert.equal(json.receipt.earnedStamps,1);}
  assert.equal(h.data().sales.length,1);assert.equal(h.data().saleItems[0].unit_price,600);assert.equal(h.data().saleItems[0].catalog_unit_price,600);assert.equal(h.data().catalog[0].price,600);assert.equal(h.data().auditLog.at(-1).actor_username,"admin135");
  assert.equal(h.data().rewardWallets.m1.stampProgress,1);
  const before=JSON.stringify(h.data());assert.equal((await h.call("/sales",{...body,items:[{catalogId:"color",quantity:2}]})).status,409);assert.equal(JSON.stringify(h.data()),before);
});

test('修改單價後按新價計產品95折及第10次剪吹9折；原價目及舊消費不變',async()=>{
 const h=harness();h.data().catalog.push({id:'hair',kind:'service',name:'洗剪吹',price:168,active:true},{id:'prod',kind:'product',name:'產品',price:100,active:true});h.data().rewardWallets.m1.hairVisits=9;
 h.data().sales.push({id:'old-sale',final_amount:99});
 const body={requestId:'flex-price-checkout-01',memberId:'m1',stylistId:'sty-a',items:[{catalogId:'hair',quantity:1,unitPrice:150},{catalogId:'prod',quantity:2,unitPrice:80.5}]};
 const r=await(await h.call('/sales',body)).json();assert.equal(r.receipt.hairDiscount,15);assert.equal(r.receipt.productDiscount,8.05);assert.equal(r.receipt.finalAmount,287.95);assert.equal(r.receipt.earnedStamps,0);
 assert.equal(h.data().catalog.find(c=>c.id==='hair').price,168);assert.equal(h.data().sales[0].final_amount,99);assert.equal(h.data().auditLog.at(-1).action,'sale.prices_adjusted');assert.equal(h.data().auditLog.at(-1).actor_username,'howood');
 const before=JSON.stringify(h.data());
 for(const value of [null,'',-1,'abc',1.001,1000001])assert.equal((await h.call('/sales',{...body,requestId:'invalid-price-request',items:[{catalogId:'color',quantity:1,unitPrice:value}]})).status,400);
 assert.equal(JSON.stringify(h.data()),before);
 assert.equal((await h.call('/sales',{...body,items:[{catalogId:'hair',quantity:1,unitPrice:160}]})).status,409);
});

test('首次不足600的三款剪吹只派剪吹次數，其他服務及產品不派，不能之後補發',async()=>{
 for(const [name,kind,eligible] of [['洗剪吹','service',true],['洗吹造型','service',true],['單剪','service',true],['護理','service',false],['產品','product',false]]){
  const h=harness();h.data().catalog[0]={id:'color',name,kind,price:100,active:true};
  const ref={id:'ref',role:'member',name:'介紹人',joined_date:'2026-01-01'};h.data().profiles.push(ref);h.data().rewardWallets.ref=createRewardWallet(ref,now);
  h.data().referrals.push({id:'rel',referrer_id:'ref',referred_member_id:'m1',awarded_at:null});
  const body={requestId:'referral-service-001',memberId:'m1',stylistId:'sty-a',items:[{catalogId:'color',quantity:1,unitPrice:100}]};
  assert.equal((await h.call('/sales',body)).status,200);assert.equal(h.data().rewardWallets.ref.stampProgress,0);assert.equal(h.data().rewardWallets.ref.hairVisits,eligible?1:0);
  await h.call('/sales',body);await h.call('/sales',{...body,requestId:'referral-service-002'});
  assert.equal(h.data().stampLedger.filter(s=>s.type==='referral').length,0);assert.equal(h.data().rewardWallets.ref.hairVisits,eligible?1:0);
  if(!eligible){h.data().catalog[0].kind='service';await h.call('/sales',{...body,requestId:'referral-service-003',items:[{catalogId:'color',quantity:1,unitPrice:600}]});assert.equal(h.data().rewardWallets.ref.stampProgress,0);}
 }
});

test('匯入啟用只限Howood；補入會日期不清除優惠結餘',async()=>{
 for(const name of ['sally','admin135'])assert.equal((await harness(name).call('/members/import/activate',{confirmed:true})).status,403);
 const h=harness(),member=h.data().profiles[0];member.import_source={hash:'c'.repeat(64),row:2};member.import_opening={stamps:3,hairVisits:9};member.joined_date=null;delete h.data().rewardWallets.m1;
 const body={confirmed:true,sourceHash:'c'.repeat(64),expectedCount:1,missingDateAnchor:'2026-11-01',policy:'source-balances-zero-blanks-no-retroactive-coupons-v1'};
 assert.equal((await h.call('/members/import/activate',body)).status,200);assert.equal(h.data().rewardWallets.m1.hairVisits,9);assert.equal(h.data().profiles[0].joined_date,null);
 assert.equal((await h.call('/members/joined-date',{memberId:'m1',joinedDate:'2020-01-01'})).status,200);assert.equal(h.data().rewardWallets.m1.stampProgress,3);assert.equal(h.data().rewardWallets.m1.hairVisits,9);
 assert.equal((await h.call('/sales',{requestId:'imported-ready-sale01',memberId:'m1',stylistId:'sty-a',items:[{catalogId:'color',quantity:1,unitPrice:600}]})).status,200);
});

test("過期／錯誤優惠或未核對會員，整宗交易不寫入；舊交易逐字保留",async()=>{
  const h=harness();h.data().sales.push({id:"old",member_id:"m1",subtotal:280,final_amount:252,completed_at:"2020-01-01T00:00:00Z"});
  const body={requestId:"checkout-request-002",memberId:"m1",stylistId:"sty-a",items:[{catalogId:"color",quantity:1}]};
  const before=JSON.stringify(h.data());assert.equal((await h.call("/sales",{...body,couponId:"missing"})).status,400);assert.equal(JSON.stringify(h.data()),before);
  delete h.data().rewardWallets.m1;const unreviewed=JSON.stringify(h.data());assert.equal((await h.call("/sales",body)).status,409);assert.equal(JSON.stringify(h.data()),unreviewed);
});

test("入會日期獨立於建立時間；改期不更改原消費及原印花",async()=>{
  const h=harness();const created=h.data().profiles[0].created_at,stamps=JSON.stringify(h.data().stampLedger);
  const response=await h.call("/members/joined-date",{memberId:"m1",joinedDate:"2026-02-01"});assert.equal(response.status,200);
  assert.equal(h.data().profiles[0].created_at,created);assert.equal(h.data().profiles[0].joined_date,"2026-02-01");assert.equal(JSON.stringify(h.data().stampLedger),stamps);
  const before=JSON.stringify(h.data());assert.equal((await h.call("/members/joined-date",{memberId:"m1",joinedDate:"2026-02-30"})).status,400);assert.equal(JSON.stringify(h.data()),before);
});

test("設定寫入只能由兩個主管操作，伺服器直接呼叫亦受限並記錄操作者",async()=>{
  for(const name of ["howood","sally","admin135","admin268","admin567","admin889","admin233"]){
    const h=harness(name),before=JSON.stringify(h.data());
    const response=await h.call("/actions/createCatalogItem",{args:[{name:"新項目",kind:"service",price:400,durationMinutes:60,adminId:"howood"}]});
    if(["howood","sally"].includes(name)){assert.equal(response.status,200);assert.equal(h.data().auditLog.at(-1).actor_username,name);}else{assert.equal(response.status,403);assert.equal(JSON.stringify(h.data()),before);}
  }
});

test("生日獎賞及介紹獎賞只由合資格服務觸發，一次性且不疊加重試",async()=>{
  const h=harness();h.data().profiles[0].birthday="11-01";
  h.data().profiles.push({id:"referrer",role:"member",name:"介紹人",active:true,joined_date:"2026-01-01"});
  h.data().rewardWallets.referrer=createRewardWallet(h.data().profiles[1],now);
  h.data().referrals.push({id:"r1",referrer_id:"referrer",referred_member_id:"m1",awarded_at:null});
  const body={requestId:"bonus-checkout-001",memberId:"m1",stylistId:"sty-a",items:[{catalogId:"color",quantity:1}]};
  const first=await(await h.call("/sales",body)).json();assert.equal(first.receipt.bonusStamps,1);assert.equal(h.data().rewardWallets.referrer.stampProgress,1);
  await h.call("/sales",body);assert.equal(h.data().stampLedger.filter(s=>s.type==="birthday").length,1);assert.equal(h.data().stampLedger.filter(s=>s.type==="referral").length,1);
  const second=await(await h.call("/sales",{...body,requestId:"bonus-checkout-002"})).json();assert.equal(second.receipt.bonusStamps,0);assert.equal(h.data().rewardWallets.referrer.stampProgress,1);
});

test("售價變動拒絕結帳，未知提交結果不聲稱未寫入",async()=>{
  const h=harness(),before=JSON.stringify(h.data());
  const body={requestId:"mismatch-checkout-1",memberId:"m1",stylistId:"sty-a",items:[{catalogId:"color",quantity:1}],expectedFinalAmount:1};
  assert.equal((await h.call("/sales",body)).status,409);assert.equal(JSON.stringify(h.data()),before);
  const handler=createGateway({repository:{read:async()=>{throw new Error("database unreachable");},transaction:async()=>{}},authenticate:async()=>actor("howood")});
  const response=await handler(new Request("https://backend.test/api/members"));assert.equal(response.status,500);assert.match((await response.json()).error,/未能確認操作結果/);
});

test("後端密碼雜湊有隨機鹽、不保存明文；驗證及256位隨機session",async()=>{
  const sample="synthetic-test-only";
  const first=await hashPassword(sample),second=await hashPassword(sample);
  assert.notEqual(first,second);assert.ok(!first.includes(sample));
  assert.equal(await verifyPassword(sample,first),true);assert.equal(await verifyPassword("wrong",first),false);
  assert.equal(await verifyPassword(sample,"broken"),false);
  const a=newSessionToken(),b=newSessionToken();assert.notEqual(a,b);assert.equal(a.length,43);assert.equal(tokenDigest(a).length,64);assert.notEqual(tokenDigest(a),a);
});
