/* ============================================================
 * GitHub 记录同步模块（手机版 / 电脑端共用）
 * 记录存私有仓库的 progress.json，通过 Contents API 读写。
 * 配置（token/repo）存浏览器 localStorage，仅用户自己可见。
 * ============================================================ */
"use strict";
window.GHSync = (function(){
  const CFG_KEY = "ghsync_cfg";   // {token, repo, path}
  function cfg(){ try{ return JSON.parse(localStorage.getItem(CFG_KEY)||"null"); }catch(e){ return null; } }
  function saveCfg(c){ localStorage.setItem(CFG_KEY, JSON.stringify(c)); }
  function clearCfg(){ localStorage.removeItem(CFG_KEY); }
  function ready(){ const c=cfg(); return !!(c && c.token && c.repo); }

  const api = (c, method, body) => fetch(
    `https://api.github.com/repos/${c.repo}/contents/${c.path||"progress.json"}`,
    {
      method,
      headers:{
        "Authorization": "Bearer " + c.token,
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: body ? JSON.stringify(body) : undefined,
    }
  );

  // base64 <-> utf8
  const b64encode = s => btoa(unescape(encodeURIComponent(s)));
  const b64decode = s => decodeURIComponent(escape(atob(s)));

  async function pull(){
    const c = cfg(); if (!c) return null;
    const r = await api(c, "GET");
    if (r.status === 404) return { data:null, sha:null };        // 还没有记录文件
    if (!r.ok) throw new Error("拉取失败 HTTP " + r.status);
    const j = await r.json();
    return { data: JSON.parse(b64decode(j.content)), sha: j.sha };
  }

  async function push(data, sha){
    const c = cfg(); if (!c) throw new Error("未配置同步");
    const body = { message: "sync progress " + new Date().toISOString(), content: b64encode(JSON.stringify(data)) };
    if (sha) body.sha = sha;
    const r = await api(c, "PUT", body);
    if (!r.ok){
      const t = await r.text();
      throw new Error("推送失败 HTTP " + r.status + " " + t.slice(0,120));
    }
    const j = await r.json();
    return j.content.sha;
  }

  /* 合并两端记录：prog/wrong 按题目取最新（ts 大者胜），exams 按 ts 合并去重 */
  function merge(local, remote){
    if (!remote) return local;
    if (!local) return remote;
    const mergeMap = (a, b) => {
      const out = Object.assign({}, a||{});
      for (const k in (b||{})){
        if (!out[k]) out[k] = b[k];
        else {
          const ta = out[k].ts || out[k].lastTs || 0;
          const tb = b[k].ts || b[k].lastTs || 0;
          // 错题取次数更大的；进度取 seen 更大的
          if ((b[k].count||0) > (out[k].count||0)) out[k] = b[k];
          else if ((b[k].seen||0) > (out[k].seen||0)) out[k] = b[k];
          else if (tb > ta) out[k] = b[k];
        }
      }
      return out;
    };
    const examsA = local.exams||[], examsB = remote.exams||[];
    const seenTs = new Set(examsA.map(e=>e.ts));
    const exams = examsA.concat(examsB.filter(e=>!seenTs.has(e.ts))).sort((a,b)=>a.ts-b.ts);
    return {
      prog: mergeMap(local.prog, remote.prog),
      wrong: mergeMap(local.wrong, remote.wrong),
      exams,
    };
  }

  /* 同步主入口：拉远端 → 与本地合并 → 推回 → 返回合并后的数据 */
  async function sync(localData){
    if (!ready()) throw new Error("未配置同步");
    let local = localData;
    for (let attempt = 0; attempt < 3; attempt++){
      const { data: remote, sha } = await pull();
      const merged = merge(local, remote);
      try{
        const newSha = await push(merged, sha);
        return { merged, sha: newSha };
      }catch(e){
        // 409 / does-not-match = SHA 冲突（另一端刚推过），重拉最新再合并重推
        const msg = String(e && e.message || "");
        if ((msg.includes("409") || /does not match/i.test(msg)) && attempt < 2){
          local = merged;          // 用已合并的作为新基准，避免丢本地改动
          continue;
        }
        throw e;
      }
    }
    throw new Error("同步冲突，请稍后再试");
  }

  return { cfg, saveCfg, clearCfg, ready, pull, push, sync, merge };
})();
