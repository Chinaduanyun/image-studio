(() => {
  const ns=window.ImageGen, studio=ns.studio;
  const {$,node,context,current,store}=studio;
  const dialog=$('planDesk'), fields=$('planFields');
  const labels={queued:'待确认',running:'处理中',success:'已完成',failed:'明确失败',unknown:'结果待核查'};
  const money=micros=>'¥'+(micros/1000000).toFixed(6).replace(/0{1,4}$/,'');
  const message=text=>{$('planMessage').textContent=text;};
  let session=null;
  const valid=s=>session===s && current(s.c) && s.token===ns.state.session?.token;
  const active=s=>valid(s) && !s.fault;
  function sameLogin(s) {
    const stored=ns.getStoredSession();
    return active(s) && stored.email===s.c.email && stored.token===s.token;
  }
  function fail(s,error) {
    if(!valid(s))return;
    s.fault=true;s.queue?.pause();
    message(`计划已停止：${error.message || '本地记录异常'} 请刷新后核查。`);
    draw(s);
  }
  function bind(button,fn) {
    button.onclick=async()=>{
      const s=session;
      if(!s || !active(s) || s.busy)return;
      try {await fn(s);} catch(e){if(valid(s))message(e.message || '操作未完成');}
    };
  }
  function option(label,id,values) {
    const wrap=node('label',label),select=node('select');select.id=id;
    for(const value of values)select.add(new Option(value,value));
    wrap.append(select);$('planOptions').append(wrap);return select;
  }
  function configure() {
    $('planOptions').replaceChildren();
    const models=option('模型','planModel',['gpt-image-2',...ns.image26Models]);
    option('比例','planRatio',Array.from(ns.els.aspectRatio.options,o=>o.value).filter(v=>v!=='auto'));
    option('分辨率','planResolution',['1k','2k','4k']);
    option('张数','planCount',['1','2','3','4']);
    const quality=option('质量','planQuality',['low','medium','high','xhigh','max']);
    const project=studio.projectSelect('');project.id='planProject';
    const label=node('label','归入项目');label.append(project);$('planOptions').append(label);
    models.onchange=()=>{
      const direct=ns.isImage26(models.value);quality.parentNode.hidden=!direct;
      $('planCount').disabled=!direct && !ns.isQuickBatchEnabled();
      if($('planCount').disabled)$('planCount').value='1';
    };
    models.onchange();
  }
  async function prepare(s) {
    const prompts=$('planText').value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean);
    if(!prompts.length || prompts.length>20 || prompts.some(p=>p.length>8000))throw new Error('一次加入 1–20 条，每条最多 8000 字。');
    const files=Array.from($('planFiles').files);
    const model=$('planModel').value,direct=ns.isImage26(model);
    const project=$('planProject').value,projectName=$('planProject').selectedOptions[0].textContent;
    const settings={model,size:$('planRatio').value,resolution:$('planResolution').value,n:Number($('planCount').value),bestEffortAccepted:true};
    if(direct) Object.assign(settings,{quality:$('planQuality').value,complexity:'low',output_format:'png',background:'auto',use_responses:false});
    const mb=1024*1024;
    if(files.length>16 || files.some(f=>!/^image\/(png|jpeg|webp)$/.test(f.type)||!f.size||f.size>(direct?10:5)*mb) || files.reduce((a,f)=>a+f.size,0)>(direct?100:18)*mb)throw new Error('参考图超限或格式不支持，请按创作区限制选择。');
    const refs=[];
    for(const file of files) {
      if(!sameLogin(s))throw new Error('登录状态已变化，未加入计划。');
      refs.push(direct ? (await ns.uploadDirectInput(file)).token : await ns.referenceFileToDataUrl(file));
    }
    if(refs.length)settings[direct?'image_inputs':'image_urls']=refs;
    const items=[];
    for(const prompt of prompts) {
      if(!sameLogin(s))throw new Error('登录状态已变化，未加入计划。');
      const payload={...settings,prompt};
      const quote=direct ? await ns.quoteImage26(payload) : ns.estimatePrice(payload);
      if((!direct && !quote.ok) || quote.isMaximum || !Number.isSafeInteger(quote.totalMicros) || quote.totalMicros<=0)throw new Error('无法确认价格，请检查参数。');
      if(direct)Object.assign(payload,{acceptedPriceMicros:quote.totalMicros,acceptedPricingVersion:quote.pricingVersion});
      else payload.planBudgetMicros=quote.totalMicros;
      if(ns.estimateRequestBodyBytes(payload)>ns.MAX_UPSTREAM_BODY_BYTES)throw new Error('请求体过大，请减少参考图。');
      items.push({id:ns.createIdempotencyKey(),costMicros:quote.totalMicros,payload,project,projectName,files:files.map(f=>f.name)});
    }
    if(!active(s) || !dialog.open)return;
    const pending=s.queue.snapshot().items.filter(item=>item.status==='queued');
    if(pending.length+items.length>20)throw new Error('每轮最多确认 20 条，请分批执行。');
    for(const item of items)if(!s.queue.add(item))throw new Error('无法加入，请检查计划状态。');
    await s.saved;
    if(active(s)){$('planText').value='';$('planFiles').value='';message(`已加入 ${items.length} 项，尚未提交。`);}
  }
  function description(item) {
    const p=item.payload;
    return `${p.prompt} · ${p.model} / ${p.size} / ${p.resolution}${p.quality?' / '+p.quality+' PNG':''} × ${p.n} · ${item.files.length?'参考：'+item.files.join('、'):'无参考图'} · ${item.projectName} · ${money(item.costMicros)}`;
  }
  function draw(s) {
    if(!valid(s) || !s.queue)return;
    const snap=s.queue.snapshot(), idle=snap.paused && !s.busy && !s.fault;
    fields.disabled=!idle;
    const list=$('planItems');list.replaceChildren();
    for(const [i,item] of snap.items.entries()) {
      const row=node('article'), buttons=node('div',null,'studio-row');
      row.append(node('strong',`${i+1} · ${labels[item.status]}`),node('p',description(item)));
      if(s.notes[item.id])row.append(node('p',s.notes[item.id]));
      if(item.status==='unknown')row.append(node('small',`请核对最近任务，禁止重发 · ${item.id}`));
      const op=(name,fn,disabled=false)=>{
        const btn=node('button',name,'secondary compact');btn.type='button';btn.disabled=!idle||disabled;
        bind(btn,()=>{if(!fn())message('该操作当前不可用。');});buttons.append(btn);
      };
      if(item.status==='queued'){
        for(const delta of [-1,1])op(delta<0?'上移':'下移',()=>s.queue.move(item.id,i+delta),snap.items[i+delta]?.status!=='queued');
        op('移除',()=>s.queue.remove(item.id));
      }
      if(item.status==='failed' && !snap.items.some(t=>t.retryOf===item.id))op('新建重试项',()=>s.queue.retry(item.id,ns.createIdempotencyKey()));
      row.append(buttons);list.append(row);
    }
    $('planTotals').textContent=`待发 ${money(snap.pendingMicros)} · 处理中 ${snap.running} · ${snap.paused?'已暂停':'执行中'}`;
    $('planStart').disabled=!idle || !snap.pendingMicros || !!snap.running;
    $('planPause').disabled=snap.paused;
    $('planOpen').textContent=snap.running?`批量计划 · ${snap.running} 处理中`:'批量计划';
  }
  // A version check inside the IndexedDB writer prevents a stale tab from
  // publishing dispatch intent over another tab's accepted plan.
  function changed(s,snap) {
    if(!active(s))return;
    s.saved=s.saved.then(async()=>{
      if(!active(s))throw new Error('账号或计划已变更。');
      const next=await store(s.c,'plan',record=>{
        if((record.version || 0)!==s.version)throw new Error('其他标签页已修改计划。');
        record.version=s.version+1;record.items=snap.items;record.notes={...s.notes};
      });
      s.version=next.version;
    });
    s.saved.catch(error=>fail(s,error));draw(s);
  }
  async function feed(s) {
    if(!sameLogin(s))throw new Error('登录已在其他标签页变更，请刷新后核对。');
    const r=await ns.requestJson('/api/me/tasks',{signal:AbortSignal.timeout(20000)});
    const data=r.json;
    if(!active(s)||!r.ok||!Array.isArray(data?.tasks)||!Number.isSafeInteger(data.limit)||data.limit<1||!Number.isSafeInteger(data.activeCount)||data.activeCount<0)throw new Error('无法确认任务容量。');
    return data;
  }
  const sleep=()=>new Promise(resolve=>setTimeout(resolve,3000));
  async function submit(s,item) {
    const result=(status,text)=>{s.notes[item.id]=text;return {status};};
    let sent=false;
    try {
      await s.saved;
      if(!active(s))return {status:'unknown'};
      // Do not touch the composer, editor or their pending registry. Each item
      // owns one immutable payload and the same durable key for its entire life.
      const data=await feed(s);
      if(!active(s))return {status:'unknown'};
      if(data.tasks.some(t=>t.clientRequestId===item.id))return result('unknown','发现相同请求标识，未再次提交。');
      if(data.activeCount>=data.limit || ns.state.isBusy || !dialog.open || s.queue.snapshot().paused){
        s.queue.pause();return result('failed','暂停或任务容量不足，未发送。');
      }
      await studio.bindLineage(item.id,{project:item.project});
      if(!sameLogin(s) || s.queue.snapshot().paused || !dialog.open || ns.state.isBusy){
        s.queue.pause();return result('failed','提交前已暂停或账号变化，未发送。');
      }
      if(item.payload.model==='gpt-image-2' ? item.payload.planBudgetMicros!==item.costMicros :
          !ns.isImage26(item.payload.model) || item.payload.acceptedPriceMicros!==item.costMicros) {
        s.queue.pause();return result('failed','报价信息不一致，未提交。');
      }
      sent=true;
      const response=await ns.submitGeneration(item.payload,item.id,AbortSignal.timeout(120000));
      if(!active(s))return {status:'unknown'};
      if(!response.ok) {
        const code=response.json?.error?.code;
        if(([400,402,403].includes(response.status) && response.json?.error?.message) || ['active_request_limit','plan_price_changed'].includes(code)) {
          s.queue.pause();return result('failed',ns.getErrorMessage(response,'请求被拒绝，未提交。'));
        }
        return result('unknown','未获得明确回执。');
      }
      const taskId=ns.extractTaskId(response.json),batchId=ns.extractBatchId(response.json);
      if((!taskId && !batchId) || (response.json?.clientRequestId && response.json.clientRequestId!==item.id))return result('unknown','回执缺少匹配的任务标识。');
      for(let attempt=0;attempt<200;attempt++) {
        const task=(await feed(s)).tasks.find(t=>t.clientRequestId===item.id);
        if(task && ['submission_unknown','attention_required','unknown'].includes(task.status))return result('unknown','服务端需要核查。');
        if(task && !task.active && task.billing?.settled===true) {
          const actual=task.billing.actualCostMicros;
          const cost=Number.isSafeInteger(actual)?`已结算 ${money(actual)}`:'金额待核对';
          if(task.imageUrls?.length && ['completed','success','succeeded','partial','partial_success'].includes(task.status)) {
            ns.markHistoryDirty();return result('success',`${task.imageUrls.length}/${item.payload.n} 张 · ${cost}`);
          }
          if(['failed','cancelled','submit_failed_refunded'].includes(task.status) && actual===0 && !task.imageUrls?.length)return result('failed',`未生成 · ${cost}`);
          return result('unknown','终态需人工核对。');
        }
        await sleep();
      }
      return result('unknown','等待超时，请从最近任务核对。');
    } catch(error) {
      return result('unknown',sent?'网络或状态查询中断。':'未能确认本地记录或任务容量，已停止。');
    } finally {
      if(valid(s) && sent)void ns.loadMe().catch(()=>{});
    }
  }
  async function start(s) {
    await s.saved;
    const snap=s.queue.snapshot(), pending=snap.items.filter(i=>i.status==='queued');
    if(!pending.length||snap.running||!snap.paused)return;
    if(pending.length>20)throw new Error('每轮最多 20 条待发项，请先移除多余条目。');
    const data=await feed(s);
    if(!dialog.open || !active(s))return;
    if(ns.state.isBusy || data.activeCount>=data.limit)throw new Error('当前没有可用请求位，请稍后重试。');
    if(snap.pendingMicros>ns.state.session.user.balanceMicros)throw new Error('余额不足，请减少待发项目。');
    const detail=pending.map((item,i)=>`${i+1}. ${money(item.costMicros)} · ${item.payload.n} 张 · ${item.payload.prompt.slice(0,40)}`).join('\n');
    if(!confirm(`仅提交待发 ${pending.length} 项，待发总预算 ${money(snap.pendingMicros)}。生成将扣费，规格尽力满足。暂停不会取消已发任务。\n${detail}\n确认按计划中列出的逐项参数和预算执行？`))return;
    if(!sameLogin(s)||!s.queue.start(snap.revision,snap.pendingMicros,data.limit-data.activeCount))throw new Error('计划已变化，请重新确认。');
    message('按顺序发送。结果未知时自动暂停，不会重发。');
  }
  async function open() {
    const c=context();
    if(!current(c) || ns.state.isBusy)return;
    dialog.showModal();fields.disabled=true;$('planStart').disabled=$('planPause').disabled=true;
    try {
      const meta=await store(c,'library');
      if(!current(c)||!dialog.open)return;
      studio.state.meta=meta;
      if(!session){
        const record=await store(c,'plan');
        if(!current(c)||!dialog.open)return;
        const s={c,token:ns.state.session.token,version:record.version||0,notes:record.notes||{},saved:Promise.resolve()};
        configure();
        s.queue=window.StudioBatchPlan.create({limit:Math.min(2,ns.state.publicConfig.limits?.maxActiveRequests || 1),restored:record.items || [],submit:item=>submit(s,item),onChange:snap=>changed(s,snap)});
        session=s;
      } else {
        const project=$('planProject'),value=project.value;
        project.replaceChildren(...studio.projectSelect(value).options);
      }
      message('本浏览器保存计划。刷新后未发项须重新确认，状态不明项请在最近任务核对。');draw(session);
    } catch(e){if(current(c))message(`无法读取计划：${e.message}`);}
  }
  $('planOpen').onclick=open;
  $('planClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>session?.queue.pause());
  $('planPause').onclick=()=>session?.queue.pause();
  for(const [id,fn] of [['planAdd',prepare],['planStart',start]])bind($(id),async s=>{
    s.busy=true;draw(s);
    try {await fn(s);} finally {s.busy=false;draw(s);}
  });
  studio.reset=()=>{
    session?.queue.dispose();session=null;dialog.close();
    $('planText').value='';$('planFiles').value='';$('planOpen').textContent='批量计划';
    for(const id of ['planItems','planOptions','planTotals','planMessage'])$(id).replaceChildren();
  };
})();
