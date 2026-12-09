/* 数据字典管理系统 —— 本地刷题内核 */
"use strict";

/* ================= 存储层 ================= */
const LS = {
  get(k, d){ try{ const v = localStorage.getItem("dds_"+k); return v==null?d:JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ localStorage.setItem("dds_"+k, JSON.stringify(v)); },
  del(k){ localStorage.removeItem("dds_"+k); }
};

const store = {
  banks: () => LS.get("banks", []),                    // [{id,name,mode,count,builtin,questions}]
  saveBanks(b){ LS.set("banks", b); },
  progress: () => LS.get("progress", {}),              // {qid:{seen,correct,wrong,last}}
  saveProgress(p){ LS.set("progress", p); },
  exams: () => LS.get("exams", []),                    // [{id,ts,score,correct,total,duration,details:[{qid,pick,answer,ok,timeout}]}]
  saveExams(e){ LS.set("exams", e); },
  wrong: () => LS.get("wrong", {}),                    // {qid:{count,lastTs,lastExamId}}
  saveWrong(w){ LS.set("wrong", w); },
  settings: () => LS.get("settings", {perQ:60, examCount:100}),
  saveSettings(s){ LS.set("settings", s); },
  apiKey: () => LS.get("apikey", ""),
  aiCache: () => LS.get("aicache", {}),
  saveAiCache(c){ try{ LS.set("aicache", c); }catch(e){ /* 容量满时忽略 */ } },
};

/* 首次运行：导入内置题库 */
(function bootstrap(){
  if (!LS.get("booted", false)){
    const banks = [];
    if (window.PRACTICE_611) banks.push({id:"bk_practice611", name:"章节练习题（611 题）", mode:"practice", count:window.PRACTICE_611.length, builtin:true, questions:window.PRACTICE_611});
    if (window.EXAM_1081) banks.push({id:"bk_exam1081", name:"真题总题库（1080 题）", mode:"exam", count:window.EXAM_1081.length, builtin:true, questions:window.EXAM_1081});
    store.saveBanks(banks);
    LS.set("booted", true);
  }
})();

/* ================= 工具 ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s??"").replace(/[&<>"]/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmtDate = ts => { const d=new Date(ts); const p=n=>String(n).padStart(2,"0"); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const fmtDur = s => `${Math.floor(s/60)}分${String(Math.round(s%60)).padStart(2,"0")}秒`;
let toastTimer=null;
function toast(msg, ms=1800){ const t=$("#toast"); t.textContent=msg; t.classList.add("on"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove("on"), ms); }
function modal(html){ $("#modalBox").innerHTML = html; $("#modal").classList.add("on"); }
function closeModal(){ $("#modal").classList.remove("on"); }
$("#modal").addEventListener("click", e=>{ if(e.target.id==="modal") closeModal(); });

function allQuestions(mode){
  return store.banks().filter(b=>b.mode===mode).flatMap(b=>b.questions.map(q=>({...q, _bank:b.name})));
}
function findQuestion(qid){
  for (const b of store.banks()){ const q = b.questions.find(x=>x.id===qid); if(q) return {...q, _bank:b.name}; }
  return null;
}

/* ================= 伪装（老板键 & 时钟 & 标题） ================= */
const BOSS_SQL = [
"-- =============================================",
"--  dw_etl_daily.sql",
"--  每日 ODS -> DWD 增量同步作业",
"--  author: zhang.wl   review: li.m",
"--  schedule: 0 2 * * * (airflow: dag_dw_daily)",
"-- =============================================",
"",
"USE dw;",
"",
"SET @biz_date = DATE_SUB(CURDATE(), INTERVAL 1 DAY);",
"SET @batch_id = CONCAT('B', DATE_FORMAT(NOW(), '%Y%m%d%H%i'));",
"",
"-- 0. 幂等：清理当日已跑分区，防止重跑产生重复数据",
"DELETE FROM dwd_trade_order_di",
"WHERE dt = @biz_date",
"  AND batch_id IN (",
"    SELECT batch_id FROM etl_batch_log",
"    WHERE job_name = 'dw_etl_daily'",
"      AND status   = 'SUCCESS'",
"  );",
"",
"-- 1. ODS 订单头增量抽取（binlog 位点由 canal 维护）",
"INSERT INTO dwd_trade_order_di",
"SELECT",
"    o.order_id,",
"    o.order_no,",
"    o.buyer_id,",
"    m.mobile        AS buyer_mobile,",
"    o.shop_id,",
"    s.shop_name,",
"    o.pay_amount    / 100.0        AS pay_amt_yuan,",
"    o.discount_amt  / 100.0        AS discount_yuan,",
"    o.freight_amt   / 100.0        AS freight_yuan,",
"    COALESCE(o.pay_time, o.create_time) AS pay_ts,",
"    o.order_status,",
"    CASE o.order_status",
"        WHEN 10 THEN 'CREATED'",
"        WHEN 20 THEN 'PAID'",
"        WHEN 30 THEN 'SHIPPED'",
"        WHEN 40 THEN 'FINISHED'",
"        WHEN 50 THEN 'CLOSED'",
"        ELSE 'UNKNOWN'",
"    END                          AS order_status_desc,",
"    o.province_code,",
"    p.province_name,",
"    @batch_id                    AS batch_id,",
"    @biz_date                    AS dt",
"FROM ods_trade_order o",
"LEFT JOIN ods_member m   ON m.member_id = o.buyer_id",
"LEFT JOIN ods_shop   s   ON s.shop_id   = o.shop_id",
"LEFT JOIN dim_region p   ON p.region_code = o.province_code",
"WHERE o.updated_at >= @biz_date",
"  AND o.updated_at <  @biz_date + INTERVAL 1 DAY",
"  AND o.is_deleted  = 0;",
"",
"-- 2. 订单明细回刷（解决先详情后头的乱序到达）",
"INSERT INTO dwd_trade_order_item_di",
"SELECT",
"    i.item_id,",
"    i.order_id,",
"    i.sku_id,",
"    g.spu_id,",
"    g.cate_id3,",
"    i.quantity,",
"    i.price / 100.0          AS price_yuan,",
"    i.quantity * i.price / 100.0 AS gmv_yuan,",
"    @batch_id,",
"    @biz_date",
"FROM ods_trade_order_item i",
"JOIN dwd_trade_order_di d ON d.order_id = i.order_id AND d.dt = @biz_date",
"LEFT JOIN ods_goods g     ON g.sku_id  = i.sku_id",
"WHERE i.updated_at >= @biz_date - INTERVAL 2 DAY;",
"",
"-- 3. 质量校验：金额不平则熔断，通知值班",
"INSERT INTO etl_quality_alert(job_name, rule_code, cnt, dt)",
"SELECT 'dw_etl_daily', 'AMOUNT_MISMATCH', COUNT(*), @biz_date",
"FROM dwd_trade_order_di",
"WHERE dt = @biz_date",
"  AND ABS(pay_amt_yuan - (",
"        SELECT IFNULL(SUM(t.gmv_yuan),0)",
"        FROM dwd_trade_order_item_di t",
"        WHERE t.order_id = dwd_trade_order_di.order_id AND t.dt = @biz_date",
"      ) - discount_yuan + freight_yuan) > 0.01",
"HAVING COUNT(*) > 100;",
"",
"-- 4. 回写批次状态",
"UPDATE etl_batch_log",
"SET status = 'SUCCESS', finished_at = NOW(), rows_out = @@ROWCOUNT",
"WHERE batch_id = @batch_id;",
"",
"-- TODO(zhang.wl): 大促期间拆 shop_id 分区并行，见 JIRA DATA-2187",
];
let bossOn = false;
function renderBoss(){
  const code = BOSS_SQL.join("\n");
  const hl = code
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/(--[^\n]*)/g,'<span class="cm">$1</span>')
    .replace(/('[^'\n]*')/g,'<span class="str">$1</span>')
    .replace(/\b(USE|SET|DELETE|FROM|WHERE|AND|IN|SELECT|INSERT|INTO|LEFT|JOIN|ON|CASE|WHEN|THEN|ELSE|END|AS|UPDATE|HAVING|COUNT|SUM|ABS|IFNULL|COALESCE|NOW|CURDATE|DATE_SUB|DATE_FORMAT|CONCAT|INTERVAL|DAY|NOT|NULL|BY|ORDER)\b/g,'<span class="kw">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g,'<span class="num">$1</span>');
  $("#bossCode").innerHTML = hl;
  $("#bossLn").textContent = BOSS_SQL.map((_,i)=>i+1).join("\n");
  $("#bossOut").innerHTML =
`<div>[02:00:01] 开始执行 dw_etl_daily.sql ...</div>
<div>[02:00:01] 连接 dw@10.12.8.31:3306 成功</div>
<div>[02:00:04] DELETE 影响行数: 0</div>
<div>[02:03:41] INSERT dwd_trade_order_di 影响行数: 1,842,390</div>
<div>[02:06:12] INSERT dwd_trade_order_item_di 影响行数: 5,207,664</div>
<div>[02:06:12] 质量校验 AMOUNT_MISMATCH: 0 行，通过</div>
<div>[02:06:12] 批次 B202612080200 执行成功，耗时 6m11s</div>`;
}
function toggleBoss(){
  bossOn = !bossOn;
  $("#boss").classList.toggle("on", bossOn);
  document.title = bossOn ? "dw_etl_daily.sql - data-warehouse - Visual Studio Code" : "数据字典管理系统";
}
document.addEventListener("keydown", e=>{
  if (e.key === "Escape"){
    // 暂停遮罩打开时：ESC 直接恢复考试，不触发老板键（避免绕过暂停遮罩看到题目）
    if ($("#pauseMask").classList.contains("on")){ resumeExam(); return; }
    if ($("#modal").classList.contains("on") && !bossOn){ closeModal(); return; }
    toggleBoss();
  }
});
renderBoss();

/* 右上角时钟（伪装 HUD） */
setInterval(()=>{
  const d = new Date(), p=n=>String(n).padStart(2,"0");
  $("#hud").textContent = `session: dv-admin · ${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const bc = $("#bossClock"); if (bc) bc.textContent = `${p(d.getHours())}:${p(d.getMinutes())}`;
}, 1000);

/* ================= 路由 ================= */
const views = {};
let quizState = null;   // 当前练习/考试状态
function go(name){
  if (readerState){ closeReader(); }
  document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("on", b.dataset.v===name));
  const main = $("#main");
  main.innerHTML = `<div class="view on"><div class="wrap" id="vwrap"></div></div>`;
  views[name]($("#vwrap"));
  main.querySelector(".view").scrollTop = 0;
}
$("#nav").addEventListener("click", e=>{
  const v = e.target.dataset && e.target.dataset.v;
  if (!v) return;
  if (quizState && quizState.mode==="exam" && quizState.running){
    if (!confirm("校验任务正在进行中，离开将放弃本次进度。确认离开？")) return;
    stopExam();
  }
  quizState = null;
  go(v);
});

/* ================= 首页 ================= */
views.home = function(el){
  const banks = store.banks();
  const pCnt = banks.filter(b=>b.mode==="practice").reduce((s,b)=>s+b.count,0);
  const eCnt = banks.filter(b=>b.mode==="exam").reduce((s,b)=>s+b.count,0);
  const prog = store.progress();
  const seen = Object.keys(prog).length;
  const wrongCnt = Object.keys(store.wrong()).length;
  const exams = store.exams();
  const last = exams[exams.length-1];
  el.innerHTML = `
    <p class="muted small">内部工具 · 数据治理团队维护 · 本页数据仅保存在当前浏览器</p>
    <div class="stat-grid">
      <div class="stat"><div class="n">${pCnt}</div><div class="l">词条库记录数</div></div>
      <div class="stat"><div class="n">${eCnt}</div><div class="l">校验规则记录数</div></div>
      <div class="stat"><div class="n">${seen}</div><div class="l">已浏览词条</div></div>
      <div class="stat"><div class="n">${wrongCnt}</div><div class="l">异常记录</div></div>
    </div>
    <div class="mode-row">
      <div class="mode-card" id="goPractice">
        <h3>词条浏览</h3>
        <p>按数据源逐条浏览词条定义，可随时查看标准释义与智能解读。适合每日一章的节奏。</p>
      </div>
      <div class="mode-card" id="goExam">
        <h3>数据校验</h3>
        <p>从全部校验规则中随机抽取 100 条执行校验，每条限时 60 秒，结束生成校验报告（60 分合格）。</p>
      </div>
    </div>
    <hr class="sp">
    <div class="card" style="display:flex;gap:18px;align-items:center">
      <div id="qrcode" style="background:#fff;padding:8px;border-radius:8px;flex:none"></div>
      <div>
        <h3 style="font-size:14px;color:var(--text);margin-bottom:6px">手机刷题</h3>
        <p class="small muted" style="margin-bottom:8px">手机扫码（或微信扫一扫）直接打开移动版，无需传文件；题库更新后刷新即最新。</p>
        <input id="mobUrl" readonly style="width:100%;font-size:12px;font-family:monospace" value="">
      </div>
    </div>
    ${last ? `<div class="card small muted">最近校验：${fmtDate(last.ts)} · 得分 <b class="${last.score>=60?"pass":"fail"}">${last.score}</b> · 用时 ${fmtDur(last.duration)} · <a class="link" id="lastReport">查看报告</a></div>` : `<div class="card small muted">尚未执行过校验任务。</div>`}
  `;
  // 手机版二维码：优先用配置的 Pages 地址，否则给局域网地址
  const mobUrl = LS.get("mob_url", "https://dongliang1927.github.io/CDGA/m.html");
  el.querySelector("#mobUrl").value = mobUrl;
  try{ new QRCode(el.querySelector("#qrcode"), {text: mobUrl, width: 110, height: 110, correctLevel: QRCode.CorrectLevel.M}); }catch(e){}
  el.querySelector("#mobUrl").onclick = function(){ this.select(); };
  el.querySelector("#goPractice").onclick = ()=>go("practice");
  el.querySelector("#goExam").onclick = ()=>go("exam");
  const lr = el.querySelector("#lastReport");
  if (lr) lr.onclick = ()=>showExamReport(last);
};

/* ================= 练习模式 ================= */
let practiceCfg = null;
views.practice = function(el){
  const banks = store.banks().filter(b=>b.mode==="practice");
  if (!banks.length){
    el.innerHTML = `<div class="card">暂无词条数据源。请先到 <a class="link" id="toBank">数据源管理</a> 上传 PDF。</div>`;
    el.querySelector("#toBank").onclick = ()=>go("banks");
    return;
  }
  // 数据源 + 章节两级选择
  const pmarks = LS.get("pmarks", {});
  let html = `<h3 style="font-size:15px;color:var(--text);margin-bottom:14px">选择浏览范围</h3>`;
  for (const b of banks){
    const chapters = [...new Set(b.questions.map(q=>q.chapter||"未分类"))];
    const allSid = "pm_"+b.id+"|";
    const allMark = pmarks[allSid];
    html += `<div class="card">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap">
        <b style="color:var(--text)">${esc(b.name)}</b>
        <span class="tag">${b.count} 条</span>
        <span class="sp" style="flex:1"></span>
        <button class="btn sm primary" data-bank="${b.id}" data-ch="">顺序浏览全部</button>
        <button class="btn sm" data-bank="${b.id}" data-ch="__rand">随机浏览全部</button>
        ${allMark!=null?`<button class="btn sm" data-resume="${allMark}" data-bank="${b.id}" data-ch="" style="color:var(--acc)">续上次 ${allMark+1}/${b.count}</button>`:""}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${chapters.map(c=>{
          const n = b.questions.filter(q=>(q.chapter||"未分类")===c).length;
          const sid = "pm_"+b.id+"|"+c;
          const pm = pmarks[sid];
          return `<button class="btn sm" data-bank="${b.id}" data-ch="${esc(c)}">${esc(c)} <span class="faint">${n}</span></button>`
            + (pm!=null?`<button class="btn sm" data-resume="${pm}" data-bank="${b.id}" data-ch="${esc(c)}" style="color:var(--acc)">续 ${pm+1}</button>`:"");
        }).join("")}
      </div>
    </div>`;
  }
  el.innerHTML = html;
  el.querySelectorAll("button[data-bank]").forEach(btn=>{
    btn.onclick = ()=>{
      const bank = banks.find(b=>b.id===btn.dataset.bank);
      let qs = bank.questions;
      const ch = btn.dataset.ch;
      if (ch === "__rand") qs = [...qs].sort(()=>Math.random()-.5);
      else if (ch) qs = qs.filter(q=>(q.chapter||"未分类")===ch);
      startPractice(qs, bank.name + (ch&&ch!=="__rand" ? " · "+ch : ""), {
        sid: "pm_"+bank.id+"|"+ch,
        startIdx: btn.dataset.resume!=null ? +btn.dataset.resume : 0,
      });
    };
  });
};

function startPractice(questions, label, opts){
  opts = opts || {};
  quizState = {
    mode:"practice", running:true, qs:questions,
    idx: Math.min(opts.startIdx||0, Math.max(0, questions.length-1)),
    label, sid: opts.sid||null, drill: !!opts.drill, fromWrong: !!opts.fromWrong,
    done: {},          // {idx:{pick,ok}} 本次练习会话的作答痕迹，返回上一条时保留
  };
  renderQuiz();
}

/* ================= 模拟考模式 ================= */
views.exam = function(el){
  const cnt = allQuestions("exam").length;
  const s = store.settings();
  const wrongCnt = Object.keys(store.wrong()).length;
  el.innerHTML = `
    <div class="card">
      <h3 style="font-size:15px;color:var(--text);margin-bottom:10px">数据校验任务配置</h3>
      <p class="muted small" style="margin-bottom:14px">从全部校验规则库（当前 ${cnt} 条）中加权随机抽取。曾出现异常的规则被抽中的概率更高（按异常次数加权，最高 4 倍）。</p>
      <div class="setrow"><span>抽取条数</span><span class="sp"></span>
        ${[20,50,100].map(n=>`<button class="btn sm ${s.examCount===n?"primary":""}" data-cnt="${n}">${n}</button>`).join("")}
      </div>
      <div class="setrow"><span>每条限时（秒）</span><span class="sp"></span>
        ${[30,60,90].map(n=>`<button class="btn sm ${s.perQ===n?"primary":""}" data-per="${n}">${n}</button>`).join("")}
      </div>
      <div class="setrow"><span>异常规则库</span><span class="sp"></span><span class="mono small muted">${wrongCnt} 条待复核</span></div>
      <div style="margin-top:16px;display:flex;gap:10px;align-items:center">
        <button class="btn primary" id="startExam" ${cnt<5?"disabled":""}>开始校验</button>
        <span class="faint small">开始后右上角显示每条倒计时，超时自动跳至下一条；满分 100，60 分合格。</span>
      </div>
      ${cnt<5?'<p class="small" style="color:var(--bad);margin-top:8px">校验规则库为空，请先到「数据源」上传。</p>':""}
    </div>`;
  el.querySelectorAll("[data-cnt]").forEach(b=>b.onclick=()=>{ const st=store.settings(); st.examCount=+b.dataset.cnt; store.saveSettings(st); views.exam(el); });
  el.querySelectorAll("[data-per]").forEach(b=>b.onclick=()=>{ const st=store.settings(); st.perQ=+b.dataset.per; store.saveSettings(st); views.exam(el); });
  el.querySelector("#startExam").onclick = ()=>startExam();
};

function weightedSample(qs, n){
  const wrong = store.wrong();
  const pool = qs.map(q=>({q, w: 1 + Math.min(3, (wrong[q.id]?.count||0))}));
  const picked = [];
  for (let i=0; i<n && pool.length; i++){
    const total = pool.reduce((s,p)=>s+p.w,0);
    let r = Math.random()*total;
    let j = 0;
    for (; j<pool.length; j++){ r -= pool[j].w; if (r<=0) break; }
    j = Math.min(j, pool.length-1);
    picked.push(pool[j].q);
    pool.splice(j,1);
  }
  return picked;
}

function startExam(){
  const s = store.settings();
  const qs = weightedSample(allQuestions("exam"), s.examCount);
  quizState = {
    mode:"exam", running:true, qs, idx:0,
    perQ: s.perQ, answers: new Array(qs.length).fill(null),
    timeouts: new Array(qs.length).fill(false),
    startTs: Date.now(), qStartTs: Date.now(), timerId: null,
  };
  renderQuiz();
  armTimer();
}
function stopExam(){ if (quizState && quizState.timerId){ clearInterval(quizState.timerId); quizState.timerId=null; quizState.running=false; } }

function armTimer(resume){
  const st = quizState;
  if (!st || st.mode!=="exam") return;
  clearInterval(st.timerId);
  if (!resume) st.qStartTs = Date.now();
  st.timerId = setInterval(()=>{
    const left = st.perQ - (Date.now()-st.qStartTs)/1000;
    const el = $("#perTimer");
    if (el){
      el.textContent = `⏱ ${Math.max(0,Math.ceil(left))}s`;
      el.classList.toggle("hot", left<=10);
    }
    if (left <= 0){
      st.timeouts[st.idx] = true;
      nextExamQ();
    }
  }, 250);
}

function nextExamQ(){
  const st = quizState;
  if (st.idx + 1 >= st.qs.length){ finishExam(); return; }
  st.idx++;
  renderQuiz();
  armTimer();
}

function finishExam(){
  const st = quizState;
  clearInterval(st.timerId); st.timerId = null; st.running = false;
  const total = st.qs.length;
  let correct = 0;
  const details = st.qs.map((q,i)=>{
    const pick = st.answers[i];
    const ok = pick === q.answer;
    if (ok) correct++;
    return {qid:q.id, pick, answer:q.answer, ok, timeout:st.timeouts[i]};
  });
  const score = Math.round(correct/total*100);
  const rec = {id:"ex"+Date.now(), ts:Date.now(), score, correct, total, duration:(Date.now()-st.startTs)/1000, details};
  const exams = store.exams(); exams.push(rec); store.saveExams(exams);
  // 错题集更新
  const wrong = store.wrong();
  for (const d of details){
    if (!d.ok) wrong[d.qid] = {count:(wrong[d.qid]?.count||0)+1, lastTs:Date.now(), lastExamId:rec.id};
    else if (wrong[d.qid]) { /* 答对不清除，保留计数但不再加权过高 */ }
  }
  store.saveWrong(wrong);
  // 进度
  const prog = store.progress();
  for (const d of details){
    const p = prog[d.qid] || {seen:0,correct:0,wrong:0};
    p.seen++; d.ok ? p.correct++ : p.wrong++; p.last = Date.now();
    prog[d.qid] = p;
  }
  store.saveProgress(prog);
  showExamReport(rec);
}

function showExamReport(rec){
  const passMark = rec.score >= 60;
  const wrongOnes = rec.details.filter(d=>!d.ok);
  const main = $("#main");
  main.innerHTML = `<div class="view on"><div class="wrap" id="vwrap"></div></div>`;
  const el = $("#vwrap");
  el.innerHTML = `
    <div class="card" style="text-align:center;padding:34px">
      <div class="small muted">校验报告 · ${fmtDate(rec.ts)}</div>
      <div class="score-big ${passMark?"pass":"fail"}">${rec.score}</div>
      <div class="small ${passMark?"pass":"fail"}" style="margin-bottom:6px">${passMark?"✓ 校验通过（≥60）":"✗ 未通过（<60）"}</div>
      <div class="muted small">${rec.correct} / ${rec.total} 条通过 · 用时 ${fmtDur(rec.duration)} · ${rec.details.filter(d=>d.timeout).length} 条超时</div>
      <div style="margin-top:18px;display:flex;gap:10px;justify-content:center">
        <button class="btn primary" id="againExam">再来一轮</button>
        <button class="btn" id="backHome">返回概览</button>
      </div>
    </div>
    <h4 style="color:var(--text);font-size:14px;margin:6px 0 10px">异常条目（${wrongOnes.length}）</h4>
    <div id="revList"></div>`;
  el.querySelector("#againExam").onclick = ()=>{ go("exam"); };
  el.querySelector("#backHome").onclick = ()=>{ go("home"); };
  const list = el.querySelector("#revList");
  if (!wrongOnes.length){ list.innerHTML = `<div class="card muted small">本轮无异常，全部通过。</div>`; return; }
  list.innerHTML = wrongOnes.map((d,i)=>{
    const q = findQuestion(d.qid);
    if (!q) return "";
    return `<div class="review-item">
      <div class="meta small" style="margin-bottom:6px">
        <span class="tag">${esc(q._bank)}</span>
        ${d.timeout?'<span class="tag" style="color:var(--warn)">超时</span>':""}
      </div>
      <div class="st">${esc(q.stem)}</div>
      <div class="meta">
        你的选择：<b class="${d.pick?"bad":"warn"}" style="color:${d.pick?"var(--bad)":"var(--warn)"}">${d.pick||"未作答"}</b>
        · 标准答案：<b class="ok" style="color:var(--ok)">${q.answer}</b>
        ${q.options[q.answer]?(" — "+esc(q.options[q.answer]).slice(0,60)):""}
      </div>
      <div class="meta" style="margin-top:6px">${q.explain?("参考解析："+esc(q.explain)):""}</div>
      <div style="margin-top:8px"><button class="btn sm" data-ai="${d.qid}">AI 解读</button><span class="ai-slot small muted" id="ai_${d.qid}" style="margin-left:10px"></span></div>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-ai]").forEach(b=>{
    b.onclick = ()=>aiExplain(b.dataset.ai, list.querySelector("#ai_"+CSS.escape(b.dataset.ai)));
  });
}

/* ================= 答题渲染（练习 & 考试共用） ================= */
function renderQuiz(){
  const st = quizState;
  const q = st.qs[st.idx];
  const main = $("#main");
  main.innerHTML = `<div class="view on"><div class="wrap" id="vwrap"></div></div>`;
  const el = $("#vwrap");
  const isExam = st.mode === "exam";
  const rec = !isExam ? (st.done && st.done[st.idx]) : null;   // 练习：本题作答痕迹
  const picked = isExam ? st.answers[st.idx] : (rec ? rec.pick : null);
  el.innerHTML = `
    <div class="quiz-top">
      <button class="btn sm" id="backBtn">← 返回</button>
      <span class="tag">${esc(st.label||"数据校验")}</span>
      <span class="mono">${st.idx+1} / ${st.qs.length}</span>
      <span class="sp"></span>
      ${isExam?`<button class="btn sm" id="pauseBtn">⏸ 暂停</button> <span id="perTimer">⏱ ${st.perQ}s</span>`:`<span class="faint">词条编号 ${esc(q.id)}</span>`}
    </div>
    <div class="qcard">
      <div class="qmeta">
        ${q.chapter?`<span>§ ${esc(q.chapter)}</span>`:""}
        <span>${esc(q._bank||"")}</span>
      </div>
      <div class="qstem">${esc(q.stem)}</div>
      <div id="opts">
        ${Object.entries(q.options).map(([k,v])=>{
          let cls = "opt";
          if (!isExam && rec){
            cls += " dis";
            if (k === q.answer) cls += " right";
            else if (k === rec.pick && !rec.ok) cls += " wrong";
          }
          return `<div class="${cls}" data-k="${k}">
            <span class="k">${k}</span><span class="v">${esc(v)}</span>
          </div>`;
        }).join("")}
      </div>
      <div class="q-actions">
        ${isExam
          ? `<button class="btn primary" id="confirmBtn" disabled>确认并继续 →</button>
             <span class="faint small">确认后立即跳转；或等待倒计时结束自动跳转</span>`
          : `<button class="btn" id="showAnsBtn">查看释义</button>
             <button class="btn" id="aiBtn">AI 解读</button>`}
      </div>
      <div class="ansbox ${!isExam && rec ? "on":""}" id="ansbox">
        <div class="row"><span class="lbl">标准释义</span><span class="val ok" id="ansLine" style="color:var(--ok)">${!isExam && rec ? `你的选择 <b style="color:${rec.ok?"var(--ok)":"var(--bad)"}">${rec.pick}</b> · 标准释义 ` : ""}<b style="color:var(--ok)">${q.answer}</b>${q.options[q.answer]?" — "+esc(q.options[q.answer]):""}</span></div>
        ${q.explain?`<div class="row"><span class="lbl">参考解析</span><span class="val">${esc(q.explain)}</span></div>`:""}
        <div class="row" id="aiRow" style="display:none"><span class="lbl">AI 解读</span><span class="val" id="aiText"></span></div>
      </div>
      ${!isExam?`<div class="qnav">
        <button class="btn" id="prevQ" ${st.idx===0?"disabled":""}>← 上一条</button>
        <button class="btn primary" id="nextQ">${st.idx+1>=st.qs.length?"完成浏览":"下一条 →"}</button>
      </div>`:""}
    </div>`;

  const optEls = el.querySelectorAll(".opt");
  if (isExam){
    el.querySelector("#backBtn").onclick = ()=>pauseExam("back");
    el.querySelector("#pauseBtn").onclick = ()=>pauseExam("pause");
    optEls.forEach(o=>o.onclick = ()=>{
      if (st.answers[st.idx]) return;
      st.answers[st.idx] = o.dataset.k;
      optEls.forEach(x=>x.classList.toggle("sel", x===o));
      el.querySelector("#confirmBtn").disabled = false;
    });
    if (picked){
      optEls.forEach(x=>x.classList.toggle("sel", x.dataset.k===picked));
      el.querySelector("#confirmBtn").disabled = false;
    }
    el.querySelector("#confirmBtn").onclick = ()=>{ clearInterval(st.timerId); nextExamQ(); };
  } else {
    el.querySelector("#backBtn").onclick = ()=>{ savePracticeMark(); quizState=null; go("practice"); };
    optEls.forEach(o=>o.onclick = ()=>{
      if (st.done[st.idx]) return;              // 已作答过，保留痕迹不再重复
      const ok = o.dataset.k === q.answer;
      st.done[st.idx] = {pick: o.dataset.k, ok};
      optEls.forEach(x=>{
        x.classList.add("dis");
        if (x.dataset.k === q.answer) x.classList.add("right");
        else if (x === o && !ok) x.classList.add("wrong");
      });
      revealPractice(el, q, st, ok);
      // 记录进度 + 错题
      const prog = store.progress();
      const p = prog[q.id] || {seen:0,correct:0,wrong:0};
      p.seen++; ok ? p.correct++ : p.wrong++; p.last = Date.now();
      prog[q.id] = p; store.saveProgress(prog);
      if (!ok){
        const w = store.wrong();
        w[q.id] = {count:(w[q.id]?.count||0)+1, lastTs:Date.now(), src:"practice"};
        store.saveWrong(w);
      } else if (st.fromWrong){
        // 错题重练答对 → 移出异常记录
        const w = store.wrong();
        if (w[q.id]){ delete w[q.id]; store.saveWrong(w); toast("已攻克，移出异常记录"); }
      }
      // 答对：短暂高亮后自动下一题；答错停住看解析
      if (ok){
        const myIdx = st.idx;
        setTimeout(()=>{
          if (quizState !== st || st.idx !== myIdx || st.mode !== "practice") return;
          if (st.idx+1 >= st.qs.length){ clearPracticeMark(); toast("本范围浏览完成"); quizState=null; go("practice"); return; }
          st.idx++; savePracticeMark(); renderQuiz();
        }, 700);
      }
    });
    el.querySelector("#showAnsBtn").onclick = ()=>revealPractice(el, q, st, null, true);
    el.querySelector("#aiBtn").onclick = ()=>aiExplain(q, el.querySelector("#aiText"), el);
    el.querySelector("#prevQ").onclick = ()=>{ st.idx--; savePracticeMark(); renderQuiz(); };
    el.querySelector("#nextQ").onclick = ()=>{
      if (st.idx+1 >= st.qs.length){
        clearPracticeMark();
        toast("本范围浏览完成");
        quizState = null; go("practice"); return;
      }
      st.idx++; savePracticeMark(); renderQuiz();
    };
  }
}

/* 练习进度标记：记录"下一条要看的是第几条" */
function savePracticeMark(){
  const st = quizState;
  if (!st || st.mode!=="practice" || !st.sid || st.drill) return;
  const marks = LS.get("pmarks", {});
  const nextIdx = (st.done && st.done[st.idx]) ? st.idx+1 : st.idx;   // 当前条已作答则从下一条继续
  if (nextIdx >= st.qs.length){ delete marks[st.sid]; }
  else marks[st.sid] = nextIdx;
  LS.set("pmarks", marks);
}
function clearPracticeMark(){
  const st = quizState;
  if (!st || !st.sid) return;
  const marks = LS.get("pmarks", {});
  delete marks[st.sid];
  LS.set("pmarks", marks);
}

/* 模拟考暂停：冻结本题倒计时并遮住题目（防止暂停变成免费思考时间） */
function pauseExam(){
  const st = quizState;
  if (!st || st.mode!=="exam" || !st.running) return;
  clearInterval(st.timerId); st.timerId = null;
  st.leftMs = Math.max(0, st.perQ*1000 - (Date.now()-st.qStartTs));
  $("#pauseInfo").textContent = `第 ${st.idx+1} / ${st.qs.length} 条 · 本条剩余 ${Math.ceil(st.leftMs/1000)} 秒`;
  $("#pauseMask").classList.add("on");
}
function resumeExam(){
  const st = quizState;
  $("#pauseMask").classList.remove("on");
  if (!st || st.mode!=="exam" || !st.running) return;
  st.qStartTs = Date.now() - (st.perQ*1000 - st.leftMs);
  armTimer(true);
}
function quitExam(){
  $("#pauseMask").classList.remove("on");
  stopExam();
  quizState = null;
  go("exam");
}
$("#resumeExamBtn").addEventListener("click", resumeExam);
$("#quitExamBtn").addEventListener("click", quitExam);

function revealPractice(el, q, st, ok, manual){
  const box = el.querySelector("#ansbox");
  box.classList.add("on");
  const first = box.querySelector("#ansLine") || box.querySelector(".row .val");
  const rec = st.done && st.done[st.idx];
  if (rec){
    first.innerHTML = `你的选择 <b style="color:${rec.ok?"var(--ok)":"var(--bad)"}">${rec.pick}</b> · 标准释义 <b style="color:var(--ok)">${q.answer}</b>${q.options[q.answer]?" — "+esc(q.options[q.answer]):""}`;
  }
  if (manual && !rec){
    el.querySelectorAll(".opt").forEach(x=>{
      x.classList.add("dis");
      if (x.dataset.k === q.answer) x.classList.add("right");
    });
  }
  // 若已有内置 AI 解析，预填
  if (q.ai){
    el.querySelector("#aiRow").style.display = "";
    el.querySelector("#aiText").textContent = q.ai;
  }
}

/* ================= AI 解析 ================= */
async function aiExplain(qOrId, slotEl, quizEl){
  const q = typeof qOrId === "string" ? findQuestion(qOrId) : qOrId;
  if (!q || !slotEl) return;
  // 1) 内置预生成
  if (q.ai){
    slotEl.textContent = "";
    if (quizEl){ // 练习页内
      quizEl.querySelector("#aiRow").style.display = "";
      quizEl.querySelector("#aiText").textContent = q.ai;
    } else {
      slotEl.textContent = q.ai;
    }
    return;
  }
  // 2) 缓存
  const cache = store.aiCache();
  if (cache[q.id]){ slotEl.textContent = cache[q.id]; return; }
  // 3) 在线调用
  const key = store.apiKey();
  if (!key){
    slotEl.innerHTML = `该题暂无预生成解读。可在 <a class="link" id="toSet">数据源页</a> 配置 API Key 后在线生成。`;
    const a = slotEl.querySelector("#toSet"); if (a) a.onclick = ()=>go("banks");
    return;
  }
  slotEl.textContent = "AI 解读生成中…";
  try{
    const opts = Object.entries(q.options).map(([k,v])=>`${k}. ${v}`).join("\n");
    const prompt = `你是 DAMA-DMBOK2 数据管理专家，正在为备考 CDGA（数据治理工程师）的考生讲解题目。请用简体中文、120 字左右说明：为什么正确答案是 ${q.answer}，以及其他选项为什么不合适。不要复述题干。\n\n题目：${q.stem}\n${opts}\n\n参考答案：${q.answer}`;
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method:"POST",
      headers:{"content-type":"application/json","x-api-key":key,"anthropic-version":"2023-06-01","anthropic-dangerous-direct-browser-access":"true"},
      body: JSON.stringify({model:"claude-haiku-4-5-20251001", max_tokens:600, messages:[{role:"user", content:prompt}]})
    });
    if (!resp.ok) throw new Error("HTTP "+resp.status);
    const data = await resp.json();
    const text = (data.content||[]).map(c=>c.text||"").join("").trim();
    cache[q.id] = text; store.saveAiCache(cache);
    slotEl.textContent = text;
    if (quizEl){ quizEl.querySelector("#aiRow").style.display=""; quizEl.querySelector("#aiText").textContent = text; }
  }catch(e){
    slotEl.textContent = "调用失败：" + e.message + "（检查网络或 API Key）";
  }
}

/* ================= 错题集 ================= */
views.wrong = function(el){
  const wrong = store.wrong();
  const ids = Object.keys(wrong).sort((a,b)=>wrong[b].count-wrong[a].count);
  if (!ids.length){
    el.innerHTML = `<div class="card muted">暂无异常记录。练习答错或校验未通过的条目会汇总到这里。</div>`;
    return;
  }
  el.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:12px">
      <h3 style="font-size:15px;color:var(--text)">异常记录（${ids.length}）</h3>
      <span class="sp" style="flex:1"></span>
      <button class="btn sm primary" id="drillWrong">集中复核全部</button>
      <button class="btn sm danger" id="clearWrong" style="margin-left:8px">清空</button>
    </div>
    <p class="small faint" style="margin-bottom:10px">复核答对即移出异常记录；点「重练」单独攻克某一题</p>
    <div id="wlist"></div>`;
  el.querySelector("#drillWrong").onclick = ()=>{
    const qs = ids.map(id=>findQuestion(id)).filter(Boolean);
    startPractice(qs, "异常记录复核", {drill:true, fromWrong:true});
  };
  el.querySelector("#clearWrong").onclick = ()=>{
    modal(`<p style="margin-bottom:14px">确认清空全部 ${ids.length} 条异常记录？该操作不影响历史报告。</p>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn" id="mNo">取消</button><button class="btn danger" id="mYes">清空</button></div>`);
    $("#mNo").onclick = closeModal;
    $("#mYes").onclick = ()=>{ store.saveWrong({}); closeModal(); toast("已清空"); views.wrong(el); };
  };
  const list = el.querySelector("#wlist");
  list.innerHTML = ids.slice(0,200).map(id=>{
    const q = findQuestion(id); if (!q) return "";
    const w = wrong[id];
    return `<div class="review-item">
      <div class="meta small" style="margin-bottom:4px"><span class="tag">${esc(q._bank)}</span> <span class="tag" style="color:var(--bad)">×${w.count}</span> <span class="faint">${fmtDate(w.lastTs)}</span></div>
      <div class="st small">${esc(q.stem.slice(0,80))}${q.stem.length>80?"…":""}</div>
      <div class="meta">标准答案：<b style="color:var(--ok)">${q.answer}</b></div>
      <div style="margin-top:6px;display:flex;gap:8px;align-items:center">
        <button class="btn sm primary" data-retry="${id}">重练</button>
        <button class="btn sm" data-ai="${id}">AI 解读</button>
        <span class="ai-slot small muted" id="ai_${id}" style="margin-left:4px"></span>
      </div>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-retry]").forEach(b=>{
    b.onclick = ()=>{
      const q = findQuestion(b.dataset.retry);
      if (q) startPractice([q], "单题重练", {drill:true, fromWrong:true});
    };
  });
  list.querySelectorAll("[data-ai]").forEach(b=>{
    b.onclick = ()=>aiExplain(b.dataset.ai, list.querySelector("#ai_"+CSS.escape(b.dataset.ai)));
  });
};

/* ================= 历史 ================= */
views.history = function(el){
  const exams = store.exams().slice().reverse();
  if (!exams.length){ el.innerHTML = `<div class="card muted">暂无校验历史。</div>`; return; }
  el.innerHTML = `<h3 style="font-size:15px;color:var(--text);margin-bottom:12px">校验历史（${exams.length}）</h3>
    <div class="card"><table>
      <tr><th>时间</th><th>得分</th><th>通过率</th><th>用时</th><th>超时</th><th></th></tr>
      ${exams.map(r=>`<tr>
        <td class="mono small">${fmtDate(r.ts)}</td>
        <td class="mono"><b class="${r.score>=60?"pass":"fail"}" style="color:${r.score>=60?"var(--ok)":"var(--bad)"}">${r.score}</b></td>
        <td class="mono small">${r.correct}/${r.total}</td>
        <td class="mono small">${fmtDur(r.duration)}</td>
        <td class="mono small">${r.details.filter(d=>d.timeout).length}</td>
        <td><button class="btn sm" data-rid="${r.id}">报告</button></td>
      </tr>`).join("")}
    </table></div>`;
  el.querySelectorAll("[data-rid]").forEach(b=>{
    b.onclick = ()=>showExamReport(exams.find(r=>r.id===b.dataset.rid));
  });
};

/* ================= 题库管理 + PDF 解析 ================= */
views.banks = function(el){
  const banks = store.banks();
  el.innerHTML = `
    <h3 style="font-size:15px;color:var(--text);margin-bottom:12px">数据源管理</h3>
    <div class="grid2">
      <div class="drop" data-mode="practice">＋ 上传词条数据源（PDF）<div class="faint small" style="margin-top:6px">章节练习用途，支持多份</div></div>
      <div class="drop" data-mode="exam">＋ 上传校验规则源（PDF）<div class="faint small" style="margin-top:6px">校验任务将混合抽取，支持多份</div></div>
    </div>
    <input type="file" id="pdfFile" accept=".pdf" style="display:none">
    <hr class="sp">
    <div class="card"><table>
      <tr><th>名称</th><th>用途</th><th>条数</th><th>来源</th><th></th></tr>
      ${banks.map(b=>`<tr>
        <td>${esc(b.name)}</td>
        <td><span class="tag">${b.mode==="practice"?"词条浏览":"数据校验"}</span></td>
        <td class="mono">${b.count}</td>
        <td class="small muted">${b.builtin?"内置":"手动上传"}</td>
        <td><button class="btn sm danger" data-del="${b.id}">删除</button></td>
      </tr>`).join("") || `<tr><td colspan="5" class="muted">暂无数据源</td></tr>`}
    </table></div>
    <div class="card">
      <h4 style="color:var(--text);font-size:13px;margin-bottom:8px">在线 AI 解读（可选）</h4>
      <p class="small muted" style="margin-bottom:10px">内置题库已附带预生成解读。此处配置的 Anthropic API Key 仅用于：上传新 PDF 后在线生成解读。Key 仅保存在本机浏览器。</p>
      <div style="display:flex;gap:8px">
        <input type="password" id="apiKeyIn" placeholder="sk-ant-..." style="flex:1" value="${esc(store.apiKey())}">
        <button class="btn" id="saveKey">保存</button>
        ${store.apiKey()?'<button class="btn danger" id="delKey">清除</button>':""}
      </div>
    </div>
    <div class="card small muted">
      数据备份：所有数据源与记录均保存在浏览器 localStorage。
      <button class="btn sm" id="exportBtn">导出全部数据</button>
      <button class="btn sm" id="importBtn">导入</button>
      <input type="file" id="impFile" accept=".json" style="display:none">
      <span class="faint">（清理浏览器数据前建议先导出）</span>
    </div>
    <div class="card">
      <h4 style="color:var(--text);font-size:13px;margin-bottom:8px">记录云同步（与手机版互通）</h4>
      <p class="small muted" style="margin-bottom:10px">刷题记录 / 错题集 / 模考成绩，通过你的 GitHub 私有仓库双向同步。手机版「我的」页用同一仓库配置即可。</p>
      <div id="pcSyncState" class="small" style="margin-bottom:8px;color:${window.GHSync&&GHSync.ready()?"var(--ok)":"var(--dim)"}">${window.GHSync&&GHSync.ready()?"✓ 已配置":"未配置"}</div>
      <div id="pcSyncCfg" style="display:${window.GHSync&&GHSync.ready()?"none":"block"}">
        <input id="pcRepo" placeholder="私有仓库 例: dongliang1927/cdga-sync" style="width:100%;margin-bottom:8px">
        <input id="pcToken" type="password" placeholder="fine-grained token（仅授权该仓库）" style="width:100%;margin-bottom:8px">
        <button class="btn sm primary" id="pcSave">保存配置</button>
      </div>
      <div style="display:flex;gap:8px;margin-top:8px">
        ${window.GHSync&&GHSync.ready()?'<button class="btn sm primary" id="pcSyncNow">立即同步</button><button class="btn sm ghost" id="pcClear" style="color:var(--bad)">清除配置</button>':""}
      </div>
    </div>`;
  const fileIn = el.querySelector("#pdfFile");
  let upMode = "practice";
  el.querySelectorAll(".drop").forEach(d=>d.onclick = ()=>{ upMode = d.dataset.mode; fileIn.click(); });
  fileIn.onchange = ()=>{ if (fileIn.files[0]) importPdf(fileIn.files[0], upMode, el); fileIn.value=""; };
  el.querySelectorAll("[data-del]").forEach(b=>b.onclick = ()=>{
    const bk = banks.find(x=>x.id===b.dataset.del);
    modal(`<p style="margin-bottom:14px">删除数据源「${esc(bk.name)}」（${bk.count} 条）？</p>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn" id="mNo">取消</button><button class="btn danger" id="mYes">删除</button></div>`);
    $("#mNo").onclick = closeModal;
    $("#mYes").onclick = ()=>{ store.saveBanks(store.banks().filter(x=>x.id!==bk.id)); closeModal(); toast("已删除"); views.banks(el); };
  });
  el.querySelector("#saveKey").onclick = ()=>{ LS.set("apikey", el.querySelector("#apiKeyIn").value.trim()); toast("已保存"); views.banks(el); };
  const dk = el.querySelector("#delKey");
  if (dk) dk.onclick = ()=>{ LS.set("apikey",""); toast("已清除"); views.banks(el); };
  el.querySelector("#exportBtn").onclick = ()=>{
    const blob = new Blob([JSON.stringify({banks:store.banks(),progress:store.progress(),exams:store.exams(),wrong:store.wrong(),settings:store.settings()})], {type:"application/json"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "dds-backup-"+Date.now()+".json"; a.click();
  };
  el.querySelector("#importBtn").onclick = ()=>el.querySelector("#impFile").click();
  el.querySelector("#impFile").onchange = async e=>{
    const f = e.target.files[0]; if (!f) return;
    try{
      const d = JSON.parse(await f.text());
      if (d.banks) store.saveBanks(d.banks);
      if (d.progress) store.saveProgress(d.progress);
      if (d.exams) store.saveExams(d.exams);
      if (d.wrong) store.saveWrong(d.wrong);
      toast("导入完成"); views.banks(el);
    }catch(err){ toast("导入失败："+err.message); }
  };
  /* ---- 记录云同步（键名适配：电脑 progress ↔ 手机 prog；wrong.ts ↔ lastTs）---- */
  const pcLocal = ()=>{
    // 电脑端 progress → 手机端 prog；wrong.lastTs → ts
    const wrong = store.wrong();
    const wrongM = {};
    for (const k in wrong){ wrongM[k] = { count: wrong[k].count||0, ts: wrong[k].lastTs||0 }; }
    return { prog: store.progress(), wrong: wrongM, exams: store.exams() };
  };
  const pcApply = d=>{
    store.saveProgress(d.prog||{});
    const wrong = {};
    for (const k in (d.wrong||{})){ wrong[k] = { count: d.wrong[k].count||0, lastTs: d.wrong[k].ts||0 }; }
    store.saveWrong(wrong);
    store.saveExams(d.exams||[]);
  };
  const pcSv = el.querySelector("#pcSave");
  if (pcSv) pcSv.onclick = ()=>{
    const repo = el.querySelector("#pcRepo").value.trim();
    const token = el.querySelector("#pcToken").value.trim();
    if (!repo || !token){ toast("仓库和 token 都要填"); return; }
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)){ toast("仓库格式应为 用户名/仓库名"); return; }
    GHSync.saveCfg({token, repo, path:"progress.json"});
    toast("已保存，点「立即同步」");
    views.banks(el);
  };
  const pcSn = el.querySelector("#pcSyncNow");
  if (pcSn) pcSn.onclick = async ()=>{
    toast("同步中…");
    try{
      const { merged } = await GHSync.sync(pcLocal());
      pcApply(merged);
      toast("同步完成");
      views.banks(el);
    }catch(e){ toast("同步失败：" + e.message, 3000); }
  };
  const pcCl = el.querySelector("#pcClear");
  if (pcCl) pcCl.onclick = ()=>{ if(confirm("清除同步配置？（云端记录保留）")){ GHSync.clearCfg(); views.banks(el); } };
};

/* ---- PDF → 题库解析 ---- */
async function importPdf(file, mode, el){
  modal(`<p>正在解析「${esc(file.name)}」…</p><div class="prog"><i id="impProg"></i></div><p class="small muted" id="impMsg" style="margin-top:8px">读取页面文本</p>`);
  try{
    pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({data:buf}).promise;
    let text = "";
    for (let i=1; i<=pdf.numPages; i++){
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      let lastY = null, pageText = "";
      for (const item of tc.items){
        if (lastY !== null && Math.abs(item.transform[5]-lastY) > 2) pageText += "\n";
        pageText += item.str;
        lastY = item.transform[5];
      }
      text += pageText + "\n";
      $("#impProg").style.width = Math.round(i/pdf.numPages*70)+"%";
      $("#impMsg").textContent = `读取页面文本 ${i}/${pdf.numPages}`;
    }
    const questions = parseQuestionText(text);
    $("#impProg").style.width = "100%";
    if (questions.length < 5){
      closeModal();
      modal(`<p style="color:var(--bad)">只识别出 ${questions.length} 道题，未导入。</p>
        <p class="small muted" style="margin:10px 0">支持的版式：题号开头（如「1、」「【单选题】1/100」），选项以 A. B. C. D. 开头，答案行为「参考答案：X」或「正确答案 X」。</p>
        <div style="text-align:right"><button class="btn" onclick="document.getElementById('modal').classList.remove('on')">知道了</button></div>`);
      return;
    }
    closeModal();
    const banks = store.banks();
    banks.push({id:"bk_"+Date.now(), name:file.name.replace(/\.pdf$/i,""), mode, count:questions.length, builtin:false, questions});
    store.saveBanks(banks);
    toast(`已导入 ${questions.length} 条`);
    views.banks(el);
  }catch(e){
    closeModal();
    toast("解析失败："+e.message, 3000);
  }
}

function parseQuestionText(text){
  // 兼容两种版式：「1、题干」（611 版式）与「【单选题】1/N 题干」（1081 版式）
  let blocks = [];
  let m;
  const bracket = /【\s*(?:单选题|多选题|判断题|单选|多选)\s*】?\s*(\d+)\s*\/\s*\d+\s*、?/g;
  const bmarks = [];
  while ((m = bracket.exec(text))) bmarks.push({idx:m.index, len:m[0].length});
  if (bmarks.length >= 10){
    for (let i=0;i<bmarks.length;i++){
      const start = bmarks[i].idx + bmarks[i].len;
      const end = i+1<bmarks.length ? bmarks[i+1].idx : text.length;
      blocks.push(text.slice(start, end));
    }
  } else {
    const lines = text.split("\n");
    let cur = null;
    for (const ln of lines){
      const qm = /^(\d+)[、\.]\s*(.*)$/.exec(ln);
      if (qm && (!cur || /参考答案|正确答案/.test(cur)) ){
        if (cur) blocks.push(cur);
        cur = qm[2];
      } else if (cur !== null) cur += "\n" + ln;
    }
    if (cur) blocks.push(cur);
  }
  const questions = [];
  for (const body of blocks){
    const am = /参考答案\s*[:：]\s*([A-F]{1,4})/.exec(body)
            || /正确答案\s*[:：]?\s*([A-F]{1,4})(?![A-Za-z0-9])/.exec(body);
    if (!am) continue;
    const head = body.slice(0, am.index);
    const tail = body.slice(am.index + am[0].length);
    const em = /(?:题目解析|答案解析|解析)\s*[:：]?\s*/.exec(tail);
    const explain = em ? tail.slice(em.index + em[0].length).trim() : "";
    const opts = [];
    const re = /^([A-F])\s*[\.、]\s*/gm;
    let om;
    while ((om = re.exec(head))) opts.push({k:om[1], at:om.index, len:om[0].length});
    if (opts.length < 2) continue;
    const stem = head.slice(0, opts[0].at).replace(/\(知识点[:：][^)]*\)/g,"").trim();
    const options = {};
    for (let j=0;j<opts.length;j++){
      const e = j+1<opts.length ? opts[j+1].at : head.length;
      options[opts[j].k] = head.slice(opts[j].at+opts[j].len, e).trim();
    }
    if (!stem || !options[am[1][0]]) continue;
    questions.push({id:"u"+questions.length+"_"+Date.now()%100000, num:questions.length+1, qtype:am[1].length>1?"多选":"单选", stem, options, answer:am[1], explain, chapter:"", ai:""});
  }
  return questions;
}

/* ================= 资料库（PDF 阅读器） ================= */
const BUILTIN_DOCS = [
  {id:"doc_dmbok2", name:"DAMA-DMBOK2指南（划线版）", builtin:true, pages:768},
  {id:"doc_hexin", name:"DMBOK核心考点", builtin:true, pages:132},
  {id:"doc_beiji", name:"CDGA背记知识点", builtin:true, pages:10},
  {id:"doc_chongci", name:"CDGA考前冲刺考点", builtin:true, pages:25},
  {id:"doc_dagang", name:"CDGA课程大纲", builtin:true, pages:2},
];
function allDocs(){
  return BUILTIN_DOCS.concat(LS.get("udocs", []));   // udocs: [{id,name,pages}] 内容在 IndexedDB
}
let readerState = null;   // {panes:[{docId,pdf,page,zoom,rendering}...], dual, sync}

views.docs = function(el){
  const udocs = LS.get("udocs", []);
  const docs = allDocs();
  const marks = LS.get("docmarks", {});
  el.innerHTML = `
    <div style="display:flex;align-items:center;margin-bottom:4px">
      <h3 style="font-size:15px;color:var(--text)">资料库（${docs.length}）</h3>
      <span class="sp" style="flex:1"></span>
      <button class="btn sm" id="upDoc">＋ 上传 PDF</button>
      <input type="file" id="docFile" accept=".pdf" style="display:none">
    </div>
    <p class="small muted">单击封面开始阅读；阅读器内可切换「双开对照」，左右窗格可各自选择资料。上传的 PDF 仅保存在本机浏览器。</p>
    <div class="doc-grid">
      ${docs.map(d=>{
        const mk = marks[d.id];
        return `
        <div class="doc-card">
          <div class="nm">${esc(d.name)}</div>
          <div class="ft">
            <span class="tag">${d.builtin?"内置":"上传"}</span>
            ${d.pages?`<span class="faint small mono">${d.pages} 页</span>`:""}
            ${mk?`<span class="small" style="color:var(--acc)">上次读到 P.${mk}</span>`:""}
            <span class="sp" style="flex:1"></span>
            ${mk?`<button class="btn sm" data-open1="${d.id}" title="回到第 1 页">从头读</button>`:""}
            <button class="btn sm primary" data-open="${d.id}">${mk?"继续阅读":"阅读"}</button>
            ${d.builtin?"":`<button class="btn sm danger" data-deldoc="${d.id}">删除</button>`}
          </div>
        </div>`;
      }).join("")}
    </div>`;
  el.querySelector("#upDoc").onclick = ()=>el.querySelector("#docFile").click();
  el.querySelector("#docFile").onchange = async e=>{
    const f = e.target.files[0]; if (!f) return;
    e.target.value = "";
    try{
      toast("正在导入…");
      const buf = await f.arrayBuffer();
      pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
      const pdf = await pdfjsLib.getDocument({data: buf.slice(0)}).promise;
      const id = "udoc_" + Date.now();
      await docDB.put(id, buf);
      const list = LS.get("udocs", []);
      list.push({id, name: f.name.replace(/\.pdf$/i,""), pages: pdf.numPages});
      LS.set("udocs", list);
      toast(`已导入（${pdf.numPages} 页）`);
      views.docs(el);
    }catch(err){ toast("导入失败：" + err.message, 3000); }
  };
  el.querySelectorAll("[data-open]").forEach(b=>b.onclick = ()=>openReader(b.dataset.open));
  el.querySelectorAll("[data-open1]").forEach(b=>b.onclick = ()=>openReader(b.dataset.open1, 1));
  el.querySelectorAll("[data-deldoc]").forEach(b=>b.onclick = async ()=>{
    const id = b.dataset.deldoc;
    await docDB.del(id);
    LS.set("udocs", LS.get("udocs", []).filter(d=>d.id!==id));
    const marks = LS.get("docmarks", {}); delete marks[id]; LS.set("docmarks", marks);
    toast("已删除"); views.docs(el);
  });
};

function b64ToArrayBuffer(b64){
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i=0;i<len;i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
async function loadDocData(doc){
  if (doc.builtin){
    // 内置资料以 base64 文本存于 docs/<id>.b64，按需 fetch 解码（比内嵌 JS 省内存）
    const resp = await fetch("docs/" + encodeURIComponent(doc.id) + ".b64");
    if (!resp.ok) throw new Error("读取资料失败（HTTP "+resp.status+"）。请用「启动.command」打开，勿单独移动 index.html");
    const b64 = await resp.text();
    return b64ToArrayBuffer(b64.trim());
  }
  const buf = await docDB.get(doc.id);
  if (!buf) throw new Error("资料内容不存在（可能浏览器数据被清理）");
  return buf;
}

function openReader(docId, startPage){
  const docs = allDocs();
  const mark = (LS.get("docmarks", {}))[docId];
  readerState = {
    docs,
    panes: [{docId: docId||null, pdf:null, page: startPage || mark || 1, zoom:0, rendering:false, tocOn:false, toc:null}],
    dual: false, sync: false,
  };
  renderReader();
}

function renderReader(){
  const st = readerState;
  const main = $("#main");
  main.innerHTML = `<div class="view on flush" style="padding:0"><div class="reader" id="reader"></div></div>`;
  const R = $("#reader");
  const marks = LS.get("docmarks", {});
  const optList = sel => `<option value="">— 选择资料 —</option>` + st.docs.map(d=>`<option value="${d.id}" ${d.id===sel?"selected":""}>${esc(d.name)}</option>`).join("");
  R.innerHTML = `
    <div class="reader-bar">
      <button class="btn sm" id="rdBack">← 返回</button>
      <span class="faint">|</span>
      <button class="icon-btn ${st.dual?"on":""}" id="rdDual">${st.dual?"⿻ 退出双开":"⿻ 双开对照"}</button>
      <button class="icon-btn ${st.sync?"on":""}" id="rdSync" ${st.dual?"":"disabled style='opacity:.4'"}>⇅ 联动翻页</button>
      <button class="icon-btn ${LS.get("docdark",false)?"on":""}" id="rdDark">🌙 夜间</button>
      <span class="sp" style="flex:1"></span>
      <span class="faint small">滚轮翻页 · ←/→ 或 PgUp/PgDn</span>
    </div>
    <div class="panes">
      ${st.panes.map((p,i)=>`
        <div class="pane" data-pane="${i}">
          <div class="pane-hd">
            <button class="icon-btn ${p.tocOn?"on":""}" data-toc="${i}" title="目录">☰</button>
            <select data-sel="${i}">${optList(p.docId)}</select>
            <button class="icon-btn" data-prev="${i}">‹</button>
            <input data-page="${i}" value="${p.page}">
            <span class="mono" data-total="${i}">/ ${p.pdf?p.pdf.numPages:"-"}</span>
            <button class="icon-btn" data-next="${i}">›</button>
            <button class="icon-btn" data-zo="${i}">−</button>
            <button class="icon-btn" data-zi="${i}">＋</button>
          </div>
          <div class="pane-main">
            <div class="toc ${p.tocOn?"on":""}" data-tocpanel="${i}">
              <div class="toc-hd">目录</div>
              <div data-toclist="${i}"><div class="toc-empty">${p.docId?"读取中…":"选择资料后显示"}</div></div>
            </div>
            <div class="pane-body">
              <div class="pane-bd" data-bd="${i}">
                ${p.docId?'<div class="pane-empty">加载中…</div>':'<div class="pane-empty">从上方下拉框选择一份资料<br><span class="small faint">左右可各选一份，互相对照</span></div>'}
              </div>
            </div>
          </div>
        </div>`).join("")}
    </div>`;

  $("#rdBack").onclick = ()=>{ closeReader(); go("docs"); };
  $("#rdDual").onclick = ()=>{
    st.dual = !st.dual;
    if (!st.dual){ st.sync=false; st.panes = st.panes.slice(0,1); }
    else if (st.panes.length<2) st.panes.push({docId:null, pdf:null, page:1, zoom:0, rendering:false, tocOn:false, toc:null});
    renderReader();
  };
  $("#rdSync").onclick = ()=>{ st.sync = !st.sync; renderReader(); };
  $("#rdDark").onclick = ()=>{
    LS.set("docdark", !LS.get("docdark", false));
    applyDocDark();
    $("#rdDark").classList.toggle("on", LS.get("docdark", false));
  };
  applyDocDark();

  R.querySelectorAll("[data-sel]").forEach(s=>s.onchange = async ()=>{
    const i = +s.dataset.sel;
    const mk = s.value ? LS.get("docmarks", {})[s.value] : null;
    st.panes[i] = {docId: s.value||null, pdf:null, page: mk||1, zoom:0, rendering:false, tocOn:false, toc:null};
    if (s.value){ await mountPane(i); } else renderReader();
  });
  R.querySelectorAll("[data-prev]").forEach(b=>b.onclick = ()=>turnPage(+b.dataset.prev, -1));
  R.querySelectorAll("[data-next]").forEach(b=>b.onclick = ()=>turnPage(+b.dataset.next, 1));
  R.querySelectorAll("[data-zi]").forEach(b=>b.onclick = ()=>zoomPane(+b.dataset.zi, .15));
  R.querySelectorAll("[data-zo]").forEach(b=>b.onclick = ()=>zoomPane(+b.dataset.zo, -.15));
  R.querySelectorAll("[data-toc]").forEach(b=>b.onclick = ()=>{
    const i = +b.dataset.toc;
    const p = st.panes[i];
    p.tocOn = !p.tocOn;
    b.classList.toggle("on", p.tocOn);
    const panel = document.querySelector(`[data-tocpanel="${i}"]`);
    if (panel) panel.classList.toggle("on", p.tocOn);
    // zoom 以 pane-body 宽度计算，目录开合不影响页面大小，无需重建
  });
  R.querySelectorAll("[data-page]").forEach(inp=>inp.onchange = ()=>{
    const i = +inp.dataset.page, p = st.panes[i];
    if (!p.pdf) return;
    const n = Math.min(p.pdf.numPages, Math.max(1, parseInt(inp.value)||1));
    scrollToPage(i, n, false);
  });
  /* 触摸板丝滑连续滚动 + 捏合缩放（pinch = wheel + ctrlKey） */
  R.querySelectorAll("[data-bd]").forEach(bd=>{
    let pinchAcc = 0, pinchT = 0;
    bd.addEventListener("wheel", e=>{
      const i = +bd.dataset.bd;
      const p = st.panes[i];
      if (e.ctrlKey){   // 捏合缩放（Mac 触摸板 pinch → wheel+ctrlKey）
        e.preventDefault();
        if (!p || !p.pdf) return;
        const now = Date.now();
        if (now - pinchT > 60){ /* 连续捏合时累积 */ }
        pinchT = now;
        // deltaY<0 = 张开=放大
        const dz = -e.deltaY * 0.004;
        const nz = Math.min(4, Math.max(.3, (p.zoom||1) + dz));
        if (Math.abs(nz - p.zoom) > 0.01){
          p.zoom = nz;
          // 缩放需重建（防抖：连续捏合时只在停顿后重建一次），重建后回到当前页
          clearTimeout(p._pinchTimer);
          const keepPage = p.page;
          p._pinchTimer = setTimeout(()=>{
            p.built = false; p.sized = false; p.renderedPages = {}; p.pageEls = null;
            p.page = keepPage;
            drawPane(i);
          }, 180);
        }
        return;
      }
      // 非捏合：纵向滚交给浏览器原生平滑滚动；横向滚动（deltaX）也保留给原生
    }, {passive:false});
    // Safari 兜底：捏合走 gesture 事件
    let gStart = 0;
    bd.addEventListener("gesturestart", e=>{ e.preventDefault(); gStart = e.scale; }, {passive:false});
    bd.addEventListener("gesturechange", e=>{
      e.preventDefault();
      const i = +bd.dataset.bd, p = st.panes[i];
      if (!p || !p.pdf || !gStart) return;
      const nz = Math.min(4, Math.max(.3, (p.zoom||1) * (e.scale/gStart)));
      gStart = e.scale;
      if (Math.abs(nz - p.zoom) > 0.01){
        p.zoom = nz;
        clearTimeout(p._pinchTimer);
        const keepPage = p.page;
        p._pinchTimer = setTimeout(()=>{ p.built=false; p.sized=false; p.renderedPages={}; p.pageEls=null; p.page=keepPage; drawPane(i); }, 180);
      }
    }, {passive:false});
    bd.addEventListener("gestureend", e=>{ e.preventDefault(); gStart = 0; }, {passive:false});
    bd.addEventListener("mousedown", ()=>{ st.focusPane = +bd.dataset.bd; updatePaneFocus(); });
  });
  R.querySelectorAll(".pane").forEach((pEl, i)=>{
    pEl.addEventListener("mousedown", ()=>{ st.focusPane = i; updatePaneFocus(); });
  });
  updatePaneFocus();
  // 渲染各窗格的目录面板（数据来自 p.toc 缓存；未加载则 loadToc 完成后会自动重渲染）
  st.panes.forEach((p,i)=>{
    if (p.pdf && p.pdf.__toc && !p.toc) p.toc = p.pdf.__toc;   // renderReader 重建后从 pdf 缓存恢复
    renderTocPanel(i);
  });

  // 挂载已选择的窗格
  st.panes.forEach((p,i)=>{ if (p.docId) mountPane(i); });
}

function applyDocDark(){
  const on = LS.get("docdark", false);
  document.querySelectorAll(".pane-bd").forEach(bd=>bd.classList.toggle("dark", on));
}

/* 键盘焦点窗格：双开时鼠标点哪边，方向键就翻哪边 */
function updatePaneFocus(){
  const st = readerState; if (!st) return;
  const fi = st.focusPane || 0;
  document.querySelectorAll(".pane").forEach((pEl, i)=>{
    pEl.style.outline = (st.dual && i === fi) ? "1px solid var(--acc-dim)" : "none";
    pEl.style.outlineOffset = "-1px";
  });
}

async function mountPane(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  try{
    if (!p.pdf){
      pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
      const doc = st.docs.find(d=>d.id===p.docId);
      const buf = await loadDocData(doc);
      p.pdf = await pdfjsLib.getDocument({data: buf}).promise;
      const totalEl = document.querySelector(`[data-total="${i}"]`);
      if (totalEl) totalEl.textContent = "/ " + p.pdf.numPages;
    }
    if (!p.toc) await loadToc(i);   // 缓存目录到 p.toc，供 renderReader 渲染
    await drawPane(i);
  }catch(e){
    const bd = document.querySelector(`[data-bd="${i}"]`);
    if (bd) bd.innerHTML = `<div class="pane-empty">${esc(e.message)}</div>`;
  }
}

/* 加载目录数据到 p.toc（只算页码，不碰 DOM，渲染交给 renderReader） */
async function loadToc(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  if (!p || !p.pdf) return;
  if (p.pdf.__toc){ p.toc = p.pdf.__toc; renderTocPanel(i); return; }   // 已缓存（挂在 pdf 上，renderReader 重建不丢）
  try{
    const outline = await p.pdf.getOutline();
    if (!outline || !outline.length){ p.toc = []; p.pdf.__toc = []; renderTocPanel(i); return; }
    const flat = [];
    async function walk(items, depth){
      for (const it of items){
        let pageNum = null;
        try{
          const ref = typeof it.dest === "string" ? await p.pdf.getDestination(it.dest) : it.dest;
          if (ref && ref[0]) pageNum = (await p.pdf.getPageIndex(ref[0])) + 1;
        }catch(e){}
        flat.push({title: it.title || "(未命名)", page: pageNum, depth: Math.min(depth,3)});
        if (it.items && it.items.length) await walk(it.items, depth+1);
      }
    }
    await walk(outline, 0);
    p.pdf.__toc = flat;
    p.toc = flat;
    renderTocPanel(i);
  }catch(e){
    p.toc = []; p.pdf.__toc = [];
    renderTocPanel(i);
  }
}

/* 渲染目录面板（独立函数，loadToc 完成后和 renderReader 都会调用） */
function renderTocPanel(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  const box = document.querySelector(`[data-toclist="${i}"]`);
  if (!box || !p) return;
  if (!p.docId){ box.innerHTML = `<div class="toc-empty">选择资料后显示</div>`; return; }
  if (!p.toc){ box.innerHTML = `<div class="toc-empty">读取中…</div>`; return; }
  if (!p.toc.length){ box.innerHTML = `<div class="toc-empty">该资料没有内嵌目录</div>`; return; }
  box.innerHTML = p.toc.map((t,idx)=>
    `<div class="toc-item lvl${t.depth+1}" data-tocpg="${t.page||""}" data-tocidx="${idx}" title="${esc(t.title)}">${esc(t.title)}</div>`
  ).join("");
  box.querySelectorAll("[data-tocpg]").forEach(el=>el.onclick = ()=>{
    const pg = parseInt(el.dataset.tocpg);
    if (!pg || !p.pdf) return;
    const n = Math.min(p.pdf.numPages, Math.max(1, pg));
    scrollToPage(i, n, true);
  });
  highlightToc(i);
}

/* 目录中定位当前页所属章节并高亮 */
function highlightToc(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  const box = document.querySelector(`[data-toclist="${i}"]`);
  if (!box || !p.toc || !p.toc.length) return;
  let curIdx = -1;
  for (let k=0;k<p.toc.length;k++){
    if (p.toc[k].page && p.toc[k].page <= p.page) curIdx = k; else break;
  }
  box.querySelectorAll(".toc-item").forEach((el,k)=>el.classList.toggle("cur", k===curIdx));
  const cur = box.querySelector(".toc-item.cur");
  if (cur && cur.scrollIntoView) cur.scrollIntoView({block:"nearest"});
}

/* ===== 连续滚动模式：所有页垂直堆叠，触摸板丝滑跨页 ===== */

/* 渲染整份 PDF 为一个垂直堆叠的长画布容器（懒加载可视区附近的页） */
async function drawPane(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  if (!p.pdf || p.rendering) return;
  p.rendering = true;
  try{
    const bd = document.querySelector(`[data-bd="${i}"]`);
    if (!bd){ p.rendering = false; return; }
    // 计算缩放
    if (!p.zoom){
      const firstPage = await p.pdf.getPage(1);
      const base = firstPage.getViewport({scale:1});
      // 用 pane-body（不含目录面板）的宽度，保证目录开合不改变页面大小
      const bodyEl = bd.closest(".pane-body") || bd;
      p.zoom = Math.min(2.2, Math.max(.4, (bodyEl.clientWidth - 48) / base.width));
    }
    // 首次构建页面骨架（占位 div），随后按可见性渲染
    if (!p.built || !bd.querySelector(".pg-holder")){
      bd.innerHTML = "";
      const frag = document.createDocumentFragment();
      p.pageEls = [];
      for (let n=1; n<=p.pdf.numPages; n++){
        const holder = document.createElement("div");
        holder.className = "pg-holder";
        holder.dataset.pg = n;
        holder.style.cssText = "display:flex;justify-content:center;margin:0 auto 14px;";
        const ph = document.createElement("div");
        ph.className = "pg-ph";
        ph.dataset.pg = n;
        holder.appendChild(ph);
        frag.appendChild(holder);
        p.pageEls.push(holder);
      }
      bd.appendChild(frag);
      p.built = true;
      p.sized = false;          // 重建了骨架，需重新设置占位尺寸
      p.renderedPages = {};
      // 滚动监听：更新当前页 + 懒渲染
      if (p.scrollHandler) bd.removeEventListener("scroll", p.scrollHandler);
      p.scrollHandler = ()=>onPaneScroll(i);
      bd.addEventListener("scroll", p.scrollHandler, {passive:true});
    }
    // 设置每页占位尺寸
    await ensurePageSizes(i);
    // 渲染当前页附近
    await renderVisiblePages(i);
    // 恢复/定位到目标页
    scrollToPage(i, p.page, false);
    const inp = document.querySelector(`[data-page="${i}"]`);
    if (inp) inp.value = p.page;
    highlightToc(i);
  } finally { p.rendering = false; }
}

/* 测量并设置每页占位的宽高（用第 1 页尺寸近似所有页，避免逐页 getViewport 太慢） */
async function ensurePageSizes(i){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  if (p.sized || !p.pdf) return;
  const scale = p.zoom * (window.devicePixelRatio>1?1.6:1);
  const cssScale = p.zoom;
  const firstPage = await p.pdf.getPage(1);
  const vp = firstPage.getViewport({scale: cssScale});
  p.pageW = Math.round(vp.width);
  p.pageH = Math.round(vp.height);
  document.querySelectorAll(`[data-bd="${i}"] .pg-ph`).forEach(ph=>{
    ph.style.width = p.pageW + "px";
    ph.style.height = p.pageH + "px";
    ph.style.background = "#20242b";
    ph.style.borderRadius = "2px";
  });
  p.sized = true;
}

/* 渲染可视区（及前后各 1 页）的页为 canvas */
async function renderVisiblePages(i){
  const st = readerState; if (!st || !st.panes[i]) return;
  const p = st.panes[i];
  if (!p.pdf || !p.built) return;
  const bd = document.querySelector(`[data-bd="${i}"]`);
  if (!bd) return;
  const top = bd.scrollTop, bottom = top + bd.clientHeight;
  // 找出可视页范围
  let firstVis = 1, lastVis = 1;
  let acc = 0;
  const gap = 14;
  for (let n=1;n<=p.pdf.numPages;n++){
    const h = (p.pageH||800) + gap;
    if (acc + h >= top && firstVis===1 && acc < top) firstVis = n;
    if (acc <= bottom) lastVis = n;
    acc += h;
  }
  const from = Math.max(1, firstVis-1), to = Math.min(p.pdf.numPages, lastVis+1);
  for (let n=from;n<=to;n++){
    if (p.renderedPages[n]) continue;
    p.renderedPages[n] = true;   // 先标记，防止并发重复渲染
    renderSinglePage(i, n);
  }
}

async function renderSinglePage(i, n){
  const st = readerState; if (!st || !st.panes[i]) return;
  const p = st.panes[i];
  try{
    const holder = p.pageEls[n-1];
    if (!holder) return;
    const ph = holder.querySelector(".pg-ph");
    const page = await p.pdf.getPage(n);
    const scale = p.zoom * (window.devicePixelRatio>1?1.6:1);
    const vp = page.getViewport({scale});
    const cssScale = p.zoom;
    const cvp = page.getViewport({scale: cssScale});
    const canvas = document.createElement("canvas");
    canvas.width = vp.width; canvas.height = vp.height;
    canvas.style.width = Math.round(cvp.width)+"px";
    canvas.style.height = Math.round(cvp.height)+"px";
    canvas.style.boxShadow = "0 2px 18px rgba(0,0,0,.55)";
    await page.render({canvasContext: canvas.getContext("2d"), viewport: vp}).promise;
    // 精确尺寸（不同页可能宽高不同）
    holder.style.marginBottom = "14px";
    ph.replaceWith(canvas);
  }catch(e){ /* 单页失败忽略 */ }
}

/* 滚动时：渲染可视页 + 更新当前页码/进度/目录 */
let scrollRaf = {};
function onPaneScroll(i){
  const st = readerState; if (!st) return;
  if (scrollRaf[i]) return;
  scrollRaf[i] = requestAnimationFrame(()=>{
    scrollRaf[i] = null;
    const p = st.panes[i];
    if (!p || !p.built) return;
    renderVisiblePages(i);
    const bd = document.querySelector(`[data-bd="${i}"]`);
    if (!bd) return;
    // 当前页 = 滚动位置中线所在的页
    const mid = bd.scrollTop + bd.clientHeight/3;
    const gap = 14, h = (p.pageH||800)+gap;
    const cur = Math.min(p.pdf.numPages, Math.max(1, Math.floor(mid/h)+1));
    if (cur !== p.page){
      p.page = cur;
      const inp = document.querySelector(`[data-page="${i}"]`);
      if (inp) inp.value = cur;
      const marks = LS.get("docmarks", {});
      marks[p.docId] = cur;
      LS.set("docmarks", marks);
      highlightToc(i);
    }
  });
}

/* 滚动到指定页（丝滑） */
function scrollToPage(i, n, smooth=true){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  const bd = document.querySelector(`[data-bd="${i}"]`);
  if (!bd || !p.built) return;
  const holder = p.pageEls[n-1];
  if (!holder) return;
  p.page = n;
  const y = holder.offsetTop - 14;
  if (bd.scrollTo) bd.scrollTo({top: y, behavior: smooth ? "smooth" : "auto"});
  else bd.scrollTop = y;
  const inp = document.querySelector(`[data-page="${i}"]`);
  if (inp) inp.value = n;
  const marks = LS.get("docmarks", {});
  marks[p.docId] = n;
  LS.set("docmarks", marks);
  highlightToc(i);
}

function turnPage(i, dir){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  if (!p.pdf || !p.built) return;
  const np = Math.min(p.pdf.numPages, Math.max(1, p.page + dir));
  if (np === p.page) return;
  scrollToPage(i, np, true);
  if (st.sync && st.dual){
    const j = i===0?1:0, q = st.panes[j];
    if (q && q.pdf && q.built){
      const nq = Math.min(q.pdf.numPages, Math.max(1, q.page + dir));
      scrollToPage(j, nq, true);
    }
  }
}
function zoomPane(i, dz){
  const st = readerState; if (!st) return;
  const p = st.panes[i];
  if (!p.pdf) return;
  p.zoom = Math.min(4, Math.max(.3, (p.zoom||1) + dz));
  // 缩放需重建：清缓存重渲染
  p.built = false; p.sized = false; p.renderedPages = {}; p.pageEls = null;
  drawPane(i);
}
function closeReader(){
  readerState = null;
}
/* 阅读器键盘翻页：作用于当前聚焦的窗格（双开时点哪边控哪边） */
document.addEventListener("keydown", e=>{
  if (!readerState) return;
  if (e.target && (e.target.tagName==="INPUT"||e.target.tagName==="SELECT")) return;
  const i = readerState.focusPane || 0;
  if (e.key==="ArrowRight"||e.key==="PageDown"||e.key===" "||e.key==="ArrowDown"){ e.preventDefault(); turnPage(i,1); }
  if (e.key==="ArrowLeft"||e.key==="PageUp"||e.key==="ArrowUp"){ e.preventDefault(); turnPage(i,-1); }
});

/* ================= 启动 ================= */
go("home");
