// Run with an isolated Playwright install. No application server or provider.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { handlePublicConfig } = require('../routes/public-config');
const root = path.resolve(__dirname, '..');
const origin = 'http://127.0.0.1:19876';
const images = ['red','green','blue'].map(name => `/api/stored-images/${name}.png`);
const work = { id:'work', type:'generation', status:'completed', prompt:'test', imageUrls:images, settings:{n:3}, billing:{settled:true} };
const user = { email:'phase1@example.invalid', balanceMicros:100000000 };
const config = { writeHead(){}, end(body){ this.body = body; } };
handlePublicConfig({method:'GET'},config);
(async () => {
  const browser = await chromium.launch({ executablePath:process.env.QA_BROWSER_EXECUTABLE, headless:true });
  try {
    const page = await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const errors = [], posts = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (req.method() === 'POST') posts.push(p);
      if (p === '/' || /^\/(app\/)?[\w.-]+\.(css|js)$/.test(p)) return route.fulfill({path:path.join(root,p === '/' ? 'index.html' : p)});
      if (p === '/api/public-config') return route.fulfill({json:JSON.parse(config.body)});
      if (p === '/api/auth/login') return route.fulfill({json:{user,token:'fixture'}});
      if (p === '/api/me') return route.fulfill({json:{user}});
      if (p === '/api/me/tasks') return route.fulfill({json:{tasks:[],activeCount:0,limit:3}});
      if (p === '/api/me/logs') return route.fulfill({json:{logs:[work],page:{total:1,hasMore:false}}});
      if (p.startsWith('/api/stored-images/')) {
        const background = path.basename(p,'.png');
        const body = await require('sharp')({create:{width:16,height:16,channels:3,background}}).png().toBuffer();
        return route.fulfill({body,contentType:'image/png'});
      }
      return route.fulfill({status:404});
    });
    await page.goto(origin);
    await page.fill('#emailInput',user.email); await page.fill('#passwordInput','fixture'); await page.click('#loginBtn');
    await page.waitForFunction(()=> !ImageGen.els.runBtn.disabled);
    assert.deepEqual(await page.evaluate(async () => {
      const ns = ImageGen;
      const read = ns.addReferenceFileList([new File(['a'],'a.png',{type:'image/png'})]);
      const locked = [ns.els.runBtn.disabled,ns.els.model.disabled,ns.els.prompt.readOnly];
      await read; ns.clearReferences();
      return [...locked,ns.els.runBtn.disabled];
    }),[true,true,false,false]);
    await page.click('[data-preview-nav="library"]');
    await page.evaluate(()=>{
      window.actions = [];
      const edit = ImageGen.startEditFromUrl, add = ImageGen.addReferenceUrls;
      ImageGen.startEditFromUrl = (url,kind) => { actions.push(url); return edit(url,kind); };
      ImageGen.addReferenceUrls = urls => { actions.push(urls); return add(urls); };
    });
    for (const label of ['此图作参考','全部作参考','编辑此图']) {
      await page.click('.history-thumb');
      await page.locator('#previewHistoryDetailGallery button').nth(2).click();
      assert.equal(await page.getAttribute('#previewHistoryOpenOriginal','href'),images[2]);
      await page.locator('#previewHistoryDetailContent').getByText(label,{exact:true}).click();
      if (label !== '编辑此图') {
        await page.waitForFunction(()=>!ImageGen.referencesLoading());
        assert.equal(await page.evaluate(()=>ImageGen.state.referenceImages.length),label === '此图作参考' ? 1 : 3);
        await page.evaluate(()=>ImageGen.clearReferences());
      }
    }
    await page.waitForFunction(()=>ImageGen.state.edit?.image?.naturalWidth === 16);
    assert.equal(await page.evaluate(()=>ImageGen.state.edit.sourceUrl),images[2]);
    assert.deepEqual(await page.evaluate(()=>actions),[[images[2]],images,images[2]]);
    let confirmations = 0, approve = false;
    page.on('dialog', async dialog => { confirmations++; await (approve ? dialog.accept() : dialog.dismiss()); });
    await page.evaluate(async () => {
      ImageGen.state.edit.maskStrokes = [{points:[]}];
      await ImageGen.loadEditImage('/api/stored-images/red.png','stored');
    });
    assert.equal(confirmations,1);
    assert.deepEqual(await page.evaluate(()=>[ImageGen.state.edit.sourceUrl,ImageGen.state.edit.maskStrokes.length]),[images[2],1]);
    const replacement = {...work,id:'reuse',referenceImageCount:0,prompt:'draft B'};
    await page.evaluate(async task => {
      const ns = ImageGen;
      ns.els.prompt.value = 'draft A';
      await ns.addReferenceUrls(['/api/stored-images/red.png','/api/stored-images/green.png']);
      await ns.saveWorkspaceDraft();
      await document.getElementById('newDraftBtn').onclick();
      await ns.copyRequestToDraft(task); await ns.flushWorkspace();
    },replacement);
    assert.equal(confirmations,3);
    const reloadDraft = async () => {
      await page.reload();
      await page.waitForFunction(()=>ImageGen.state.session && !ImageGen.isWorkspaceEditLocked());
      return page.evaluate(()=>[ImageGen.els.prompt.value,ImageGen.state.referenceImages.length,
        ImageGen.state.edit.sourceUrl,ImageGen.state.edit.maskStrokes.length]);
    };
    const blue = await require('sharp')({create:{width:16,height:16,channels:3,background:'blue'}}).png().toBuffer();
    assert.deepEqual(await reloadDraft(),['draft A',2,`data:image/png;base64,${blue.toString('base64')}`,1]);
    approve = true;
    await page.evaluate(async task=>{await ImageGen.copyRequestToDraft(task);await ImageGen.flushWorkspace();},replacement);
    assert.deepEqual(await reloadDraft(),['draft B',0,'',0]);
    await page.evaluate(async()=>{await document.getElementById('newDraftBtn').onclick();await ImageGen.flushWorkspace();});
    assert.deepEqual(await reloadDraft(),['',0,'',0]);
    assert.equal(confirmations,5);
    const partial = {id:'b',batchId:'b',kind:'batch',imageUrls:[images[0],images[2]],children:[
      {index:0,imageUrls:[images[0]]},{index:1,status:'failed'},{index:2,imageUrls:[images[2]]}]};
    for (const history of [false,true]) {
      const download = page.waitForEvent('download');
      await page.evaluate(async ({partial,history})=>{
        if (!history) { ImageGen.state.result=partial; return ImageGen.downloadCurrentResultZip(); }
        ImageGen.state.myLogs=[partial];
        await ImageGen.handleHistoryClick({target:{closest:()=>({dataset:{historyAction:'download-zip',logId:'b'}})}});
      },{partial,history});
      const zip = await download;
      assert.equal(zip.suggestedFilename(),'b.zip');
      const bytes = require('node:fs').readFileSync(await zip.path());
      assert.ok(bytes.includes('b_1.png') && bytes.includes('b_3.png') && !bytes.includes('b_2.png'));
    }
    assert.deepEqual(posts,['/api/auth/login']); assert.deepEqual(errors,[]);
    console.log('PASS: reference locks, history selection, mask cancellation, draft cancel/replace/reload and both ZIP downloads; mock login only');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
