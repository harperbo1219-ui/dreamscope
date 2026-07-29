// routeResolve 纯函数测试：零 API、一秒跑完
import { routeResolve, validateResolveForm, RESOLVE_MIN_VALENCE, RESOLVE_MAX_ROUNDS } from "./dream-form.js";
let p=0,f=0; const ok=(c,m)=>{c?(p++,console.log("  ✅ "+m)):(f++,console.log("  ❌ "+m));};
const F=(o)=>({userValence:0,ownResolution:false,evidence:"",...o});
const U="可以30个人一起打怪兽那一定战无不胜";

console.log("\n=== 主路径：用户自己说出重构 ===");
{
  const r=routeResolve(F({userValence:0.8,ownResolution:true,evidence:"30个人一起打怪兽那一定战无不胜"}),2,U);
  ok(r.resolved && r.reason==="user", `引得出原话 + 正面 + 是用户自己的 → resolved (${r.reason})`);
}
console.log("\n=== evidence 是硬门（这是「结局必须来自用户」的代码化）===");
ok(!routeResolve(F({userValence:0.9,ownResolution:true,evidence:""}),2,U).resolved, "没有 evidence → 不许 resolved，哪怕分很高");
ok(!routeResolve(F({userValence:0.9,ownResolution:true,evidence:"好的"}),2,U).resolved, "evidence 太短（<4字）→ 不算重构");
{
  const r=routeResolve(F({userValence:0.9,ownResolution:true,evidence:"月光会把它变小的"}),2,U);
  ok(!r.resolved && r.reason==="noEvidence", "模型自己编了一句然后引用自己 → 用户原话里没有，挡住");
}
console.log("\n=== ownResolution：我提议、你还没答应，不算 ===");
ok(!routeResolve(F({userValence:0.7,ownResolution:false,evidence:"30个人一起打怪兽"}),2,U).resolved,
   "引得出话但不是用户自己的重构 → 不 resolved");
console.log("\n=== 情绪阈值只是辅助 ===");
{
  const r=routeResolve(F({userValence:0.1,ownResolution:true,evidence:"30个人一起打怪兽"}),2,U);
  ok(!r.resolved && r.reason==="notPositiveYet", `valence ${0.1} ≤ ${RESOLVE_MIN_VALENCE} → 还不到，但理由是「还没转正」不是「没证据」`);
}
console.log("\n=== 最后一轮兜底：没人会卡在门外 ===");
{
  const r=routeResolve(F({userValence:-0.5,ownResolution:false,evidence:"30个人一起打怪兽"}),RESOLVE_MAX_ROUNDS,U);
  ok(r.resolved && r.reason==="lastRound", "第5轮：只要引得出用户原话就收尾，不看分数");
  ok(!routeResolve(F({userValence:-0.5,evidence:""}),9,U).resolved, "第5轮但连原话都引不出 → 仍然不硬掰");
}
console.log("\n=== 边界 ===");
ok(routeResolve(null,2,U).resolved===false, "null 不抛");
ok(routeResolve(F({}),0,"").resolved===false, "空表单 + 没说过话 → false");
ok(validateResolveForm({userValence:99}).userValence===1, "越界夹紧到 [-1,1]");
ok(validateResolveForm({evidence:"x".repeat(500)}).evidence.length===120, "evidence 截断到 120");
ok(validateResolveForm(undefined).ownResolution===false, "undefined 有兜底");
{ // 引号会被剥掉再比对
  const r=routeResolve(F({userValence:0.8,ownResolution:true,evidence:"「30个人一起打怪兽」"}),2,U);
  ok(r.resolved, "evidence 带中文引号也能匹配上原话");
}
{ // 穷举：evidence 为空时，任何分数任何轮数都不该 resolved
  let allNo=true;
  for(const v of [-1,-0.5,0,0.5,1]) for(const t of [0,1,3,5,9]) for(const own of [true,false])
    if(routeResolve(F({userValence:v,ownResolution:own,evidence:""}),t,U).resolved) allNo=false;
  ok(allNo, "穷举 50 组：没有 evidence 就永远不 resolved（唯一的硬门）");
}
console.log(`\n===== routeResolve：${p} 通过 / ${f} 失败 =====`);
process.exit(f?1:0);
