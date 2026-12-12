(() => {
  const ns = window.ImageGen, $ = id => document.getElementById(id);
  const desk = $('studioDesk');
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const owner = () => ns.state.session?.user?.email;
  const context = () => ({email:owner(),epoch:ns.state.accountEpoch});
  const current = c => !!c.email && c.email === owner() && c.epoch === ns.state.accountEpoch;
  const notice = message => { $('studioNotice').textContent = message; };
  function action(label, fn, primary=false) {
    const btn = node('button',label,primary ? 'compact' : 'secondary compact');
    btn.type='button'; btn.onclick=guard(fn); return btn;
  }
  function guard(fn) {
    return async event => {
      const c=context();
      try { if (current(c)) await fn(event,c); }
      catch (e) { if (current(c)) notice(e.message || '本地操作未完成，请重试。'); }
    };
  }
  // Dedicated versioned database. Updates always read the current account's
  // record inside the same transaction; never overwrite the workspace draft.
  function store(c, bucket, change) {
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open('imageStudioLocal-v1',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('records');
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result;
        const tx=db.transaction('records',change?'readwrite':'readonly');
        const table=tx.objectStore('records'), key=[c.email,bucket];
        const read=table.get(key);
        let value, failure;
        read.onsuccess=()=>{
          try {
            if (!current(c)) throw new Error('账号已切换。');
            value=read.result ?? (bucket==='library' ? {projects:[],tags:{},links:{}} : {});
            if (change) { change(value); table.put(value,key); }
          } catch (error) { failure=error;tx.abort(); }
        };
        tx.oncomplete=()=>{db.close(); if(current(c)) resolve(value); else reject(new Error('账号已切换。'));};
        tx.onabort=()=>{db.close();reject(failure || new Error('本地保存失败，请检查浏览器存储空间。'));};
      };
    });
  }
  const state={meta:null,works:[],photos:[],filtered:[],project:'*'};
  const localUrl=url=>typeof url==='string' && /^\/api\/stored-images\/[\w-]+\.(?:png|jpe?g|webp|gif|svg)$/i.test(url);
  function photos(work) {
    if (work.assetsDeleted || work.assetsDeletedAt || work.hiddenFromHistory) return [];
    return (work.imageUrls || []).flatMap((url,i)=>{
      if (!localUrl(url)) return [];
      const child=work.children?.find(item=>item.imageUrl===url || item.imageUrls?.includes(url));
      const index=work.kind==='batch' && Number.isSafeInteger(child?.index) ? child.index : i;
      return [{work,url,index,key:JSON.stringify([work.id,url])}];
    });
  }
  const requestKey=work=>work.clientRequestId || work.client_request_id || work.idempotencyKey;
  const tag=photo=>state.meta.tags[photo.key] || {};
  const projectOf=photo=>tag(photo).project ?? state.meta.links[requestKey(photo.work)]?.project ?? '';
  function projectSelect(value,all=false) {
    const select=node('select');select.setAttribute('aria-label','归入项目');
    if(all) select.add(new Option('全部项目','*'));
    select.add(new Option('未归类',''));
    for (const p of state.meta.projects) select.add(new Option(p.name,p.id));
    select.value=value;
    return select;
  }
  async function update(c,change) {
    const meta=await store(c,'library',change);
    if (!current(c)) return;
    state.meta=meta;
  }
  async function favorite(photo,c) {
    await update(c,m=>{const t=m.tags[photo.key] ||= {};t.star=!t.star;});
    if(current(c)) render();
  }
  function thumbnail(photo) {
    const img=node('img');img.alt=`候选 ${photo.index+1}`;img.loading='lazy';
    img.src=ns.storedImageThumbnailUrl(photo.url) || photo.url;return img;
  }
  function render() {
    if (!state.meta) return;
    const filter=$('projectFilter');
    if (state.project && state.project!=='*' && !state.meta.projects.some(p=>p.id===state.project)) state.project='*';
    filter.replaceChildren(...projectSelect(state.project,true).options);filter.value=state.project;
    $('renameProject').disabled=$('removeProject').disabled=['*',''].includes(state.project);
    const q=$('studioSearch').value.trim().toLowerCase();
    state.filtered=state.photos.filter(photo=>(state.project==='*' || projectOf(photo)===state.project)
      && (!$('onlyStars').checked || tag(photo).star) && `${photo.work.prompt} ${photo.work.model}`.toLowerCase().includes(q));
    const summary=$('studioSummary');summary.replaceChildren(node('span',`${state.filtered.length} 张 · 项目与收藏仅保存在此浏览器`));
    const grid=$('studioGrid');grid.replaceChildren();
    if(!state.filtered.length) grid.append(node('p','没有匹配的图片。'));
    const byKey=new Map(state.photos.map(p=>[p.key,p])), children=new Map();
    for(const photo of state.photos) {
      const parent=state.meta.links[requestKey(photo.work)]?.parent;
      if(!parent)continue;
      if(!children.has(parent))children.set(parent,[]);
      children.get(parent).push(photo);
    }
    for (const photo of state.filtered) {
      const card=node('article'), link=node('a');link.href=photo.url;link.target='_blank';link.rel='noopener noreferrer';link.append(thumbnail(photo));
      const title=node('p',photo.work.prompt || '未命名作品');title.title=title.textContent;
      const controls=node('div',null,'studio-row');
      const select=projectSelect(projectOf(photo));
      select.onchange=guard(async (_,c)=>{
        const project=select.value;
        try { await update(c,m=>{
          if(project && !m.projects.some(p=>p.id===project)) throw new Error('项目已变化，请重新打开。');
          (m.tags[photo.key] ||= {}).project=project;
        }); } finally { if(current(c)) render(); }
      });
      const star=action(tag(photo).star?'★ 已收藏':'☆ 收藏',(_,c)=>favorite(photo,c));
      star.setAttribute('aria-pressed',String(!!tag(photo).star));controls.append(star,select);
      card.append(link,title,controls);grid.append(card);
      const parent=state.meta.links[requestKey(photo.work)]?.parent;
      const versions=node('details',null,'studio-versions');
      const descendants=children.get(photo.key) || [];
      versions.append(node('summary',`候选 ${photo.index+1} · 来源参数与版本 (${descendants.length})`));
      const s=photo.work.settings || {};
      versions.append(node('div',[photo.work.model || s.model,s.size,s.resolution,s.quality,s.output_format,s.complexity,s.n && `${s.n} 张`,photo.work.createdAt].filter(Boolean).join(' · ')),node('div',photo.work.prompt));
      if(parent)versions.append(byKey.has(parent)?versionButton('上一个版本',byKey.get(parent)):node('div','来源图片已不可用'));
      for(const child of descendants)versions.append(versionButton('分支',child));
      card.append(versions);
      if(ns.isEditableMedia(photo.url))card.append(action('从此图继续',(_,c)=>branch(photo,c),true));
      const view=()=>compare(photo);
      card.append(action('选片对比',view));
      link.onclick=e=>{e.preventDefault();view();};
    }
    if (state.filtered.length && window.StudioProjectExport) {
      const stats=window.StudioProjectExport.summary(state.filtered);
      summary.append(node('span',`关联 ${stats.workCount} 个完整作品 · 已结算 ${ns.formatMicros(stats.settledMicros)} · 未知 ${stats.unknownCount} 个（跨项目不拆分）`));
      summary.append(action('打包筛选结果',async (event,c)=>{
        const button=event.currentTarget;button.disabled=true;notice('正在打包归档原图…');
        try {
          const name=filter.selectedOptions[0].textContent;
          const result=await window.StudioProjectExport.download(state.filtered,name);
          if(current(c))notice(`已打包 ${result.downloaded} 张，跳过 ${result.skipped} 张。`);
        } finally {button.disabled=false;}
      }));
    }
  }
  function compare(photo) {
    const c=context(), list=state.filtered.slice();
    const items=list.map(p=>({id:p.key,url:p.url,label:`第 ${p.index+1} 张 · ${(p.work.prompt || '未命名').slice(0,60)}`,favorite:!!tag(p).star}));
    window.StudioCompare.open({items,index:list.indexOf(photo),
      onFavorite:(id,next)=>{
        if(!current(c))return;
        update(c,m=>{(m.tags[id] ||= {}).star=next;}).then(()=>{if(current(c))render();}).catch(()=>{
          if(current(c)){window.StudioCompare.close();notice('收藏未保存，请检查本地空间。');}
        });
      },
      onEdit:id=>{
        if(!current(c))return;
        const chosen=list.find(p=>p.key===id);
        if(!chosen || !ns.isEditableMedia(chosen.url))return notice('该格式不可编辑，请选择静态图片。');
        desk.close();void ns.startEditFromUrl(chosen.url,'stored');
      }
    });
  }
  function versionButton(label,photo) {
    const button=action(`${label} · 第 ${photo.index+1} 张 · ${(photo.work.prompt || '').slice(0,32)}`,()=>{
      state.project='*';$('onlyStars').checked=false;$('studioSearch').value='';render();
      const target=$('studioGrid').children[state.filtered.findIndex(p=>p.key===photo.key)];
      if(target){target.querySelector('details').open=true;target.scrollIntoView({block:'center'});target.querySelector('summary').focus();}
    });
    button.prepend(thumbnail(photo));return button;
  }
  async function branch(photo,c) {
    const {work,url,key}=photo;
    const model=work.model || work.settings?.model;
    if(model!=='gpt-image-2' && !ns.isImage26(model))throw new Error('历史模型已停用，请用选片中的编辑功能明确选择新模型。');
    const settings={...work.settings,n:1};
    delete settings.native_edit_mode;
    const task={id:work.id,model,kind:'task',prompt:work.prompt,settings,referenceImageCount:1,inputFiles:[{url,fileName:url.split('/').pop()}]};
    const ok=await ns.branchFromStudio(task,{parent:key,project:projectOf(photo)});
    if(!current(c))return;
    if(!ok)return notice('没有替换草稿。请检查图片是否可用、大小限制或工作区提示。');
    desk.close();ns.activateShellView('workspace');ns.els.prompt.focus();
    ns.setStatus('已从所选图片建立草稿。保留该参考图生成时会记录版本来源。','ok');
  }
  async function loadWorks(c) {
    const seen=new Set(), works=new Map(); let cursor='';
    do {
      if (!current(c)) throw new Error('账号已切换。');
      const query=new URLSearchParams({paged:'1',filter:'all',limit:'100'});
      if(cursor) query.set('cursor',cursor);
      const r=await ns.requestJson(`/api/me/logs?${query}`,{signal:AbortSignal.timeout(20000)});
      if (!r.ok || !r.json?.page || !Array.isArray(r.json.logs)) throw new Error('作品同步失败，请重新打开。');
      for(const work of r.json.logs) works.set(work.id,work);
      if (!r.json.page.hasMore) break;
      cursor=r.json.page.nextCursor;
      if(!cursor || seen.has(cursor)) throw new Error('分页已失效，请重新打开。');
      seen.add(cursor);
    } while(cursor);
    if (!current(c)) throw new Error('账号已切换。');
    return [...works.values()];
  }
  let version=0;
  async function open(_,c) {
    const op=++version;
    desk.showModal();$('studioLibrary').hidden=true;notice('正在同步作品…');
    const [meta,works]=await Promise.all([store(c,'library'),loadWorks(c)]);
    if(!current(c) || op!==version || !desk.open) return;
    Object.assign(state,{meta,works,photos:works.flatMap(photos)});
    $('studioLibrary').hidden=false;notice('');render();
  }
  async function manage(mode,c) {
    const id=state.project,existing=state.meta.projects.find(p=>p.id===id);
    if(mode==='remove') {
      if(!existing || !confirm(`移除项目“${existing.name}”？图片会回到未归类，不会删除作品。`))return;
      await update(c,m=>{
        m.projects=m.projects.filter(p=>p.id!==id);
        for(const t of [...Object.values(m.tags),...Object.values(m.links)]) if(t.project===id)t.project='';
      });
    } else {
      const name=prompt('项目名称（最多 40 字）',mode==='rename'?existing?.name:'')?.trim();
      if(!name)return;
      const next=mode==='rename'?id:ns.createIdempotencyKey();
      await update(c,m=>{
        if(name.length>40 || m.projects.some(p=>p.name===name && p.id!==next))throw new Error('项目名称重复或过长。');
        if(mode==='rename')m.projects.find(p=>p.id===id).name=name;
        else m.projects.push({id:next,name});
      });
      if(mode==='rename' && current(c))state.project=next;
    }
    if(current(c))render();
  }
  const studio=ns.studio={state,$,node,action,guard,owner,context,current,store,notice,update,render,loadWorks,photos,projectSelect,projectOf,tag,requestKey,thumbnail,favorite};
  studio.sourceFor=url=>{
    const photo=state.photos.find(p=>p.url===url) || (ns.state.myLogs || []).flatMap(photos).find(p=>p.url===url);
    return photo ? {parent:photo.key,project:state.meta ? projectOf(photo) : ''} : undefined;
  };
  studio.lineage=(settings,source)=>source==='editor' ? ns.state.edit?.studioParent
    : ns.state.referenceImages.find(ref=>ref.studioParent && settings.image_urls?.includes(ref.value))?.studioParent;
  studio.bindLineage=(id,link)=>store(context(),'library',meta=>{
    meta.links[id]={parent:link.parent,project:meta.projects.some(p=>p.id===link.project)?link.project:''};
  });
  for(const button of document.querySelectorAll('[data-studio-open]'))button.onclick=guard(open);
  $('studioClose').onclick=()=>desk.close();
  $('projectFilter').onchange=e=>{state.project=e.target.value;render();};
  $('onlyStars').onchange=$('studioSearch').oninput=render;
  for(const mode of ['new','rename','remove'])$(mode+'Project').onclick=guard((_,c)=>manage(mode,c));
  const reset=ns.resetAccountRuntime;
  ns.resetAccountRuntime=()=>{
    version++; window.StudioCompare?.close();desk.close();studio.reset?.();
    Object.assign(state,{meta:null,works:[],photos:[],filtered:[],project:'*'});
    for (const id of ['studioGrid','studioSummary','projectFilter','studioNotice'])$(id).replaceChildren();
    $('onlyStars').checked=false;$('studioSearch').value='';reset();
  };
})();
