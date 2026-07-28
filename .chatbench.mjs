import { readFileSync } from "fs";
const shot = "data:image/jpeg;base64," + readFileSync("/tmp/cb.jpg").toString("base64");
const g = JSON.parse(readFileSync("/tmp/see2_0.cache.json", "utf8"));
const dream = "我梦到有一只巨大的黑狗在废弃的教室里追我";
const post = async (b) => { const t=Date.now();
  const r=await fetch("http://localhost:3000/nightmare-chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});
  const d=await r.json(); return {ok:r.ok, ms:Date.now()-t, note:d.imageNote||"", err:d.error}; };
const A=["它一直盯着我","我跑不动了","我觉得很冷","我不敢回头","它的影子好大","我想找个出口","我叫不出声","它离我越来越近"];
const B=["如果有一盏灯呢","想有个地方躲一下","天亮会不会好点","也许可以带上朋友","要是它其实不凶呢","我想推开一扇窗","也许我可以喊出来","如果我停下来看它呢"];
const img=[], txt=[];
for (let i=0;i<8 && (img.length<9||txt.length<9);i++){
  const base={dream, finalRound:false, echo:"", language:"zh", entities:g.entities, sid:"nd"+i};
  const h1=[{role:"assistant",content:"被追着跑真的很吓人。"},{role:"user",content:A[i]}];
  let r=await post({...base, history:h1, image:shot});
  console.log(`送图 ${r.ok?r.ms+"ms":"×"+r.err}`); if(r.ok) img.push(r.ms);
  const h2=[...h1,{role:"assistant",content:"嗯，我在听。"},{role:"user",content:B[i]}];
  let r2=await post({...base, history:h2, imageNote:r.note||"画面里有一只黑狗和一排课桌，色调深蓝。"});
  console.log(`文字 ${r2.ok?r2.ms+"ms":"×"+r2.err}`); if(r2.ok) txt.push(r2.ms);
  await new Promise(x=>setTimeout(x,900));
}
const st=a=>{const s=[...a].sort((x,y)=>x-y);return `中位${s[Math.floor(s.length/2)]} 最慢${s[s.length-1]} n=${s.length}`;};
console.log("\n送图轮:",img.join(" "),"→",st(img));
console.log("文字轮:",txt.join(" "),"→",st(txt));
