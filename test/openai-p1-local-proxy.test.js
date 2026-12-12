// Real loopback-only CONNECT/TLS integration. Never contacts OpenAI or any external host.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function fixture(dir) {
  const http = require('node:http'), https = require('node:https');
  const net = require('node:net'), tls = require('node:tls'), dns = require('node:dns');
  const { once } = require('node:events');
  const sharp = require('sharp');
  const nativeConnect = net.connect.bind(net), nativeTls = tls.connect.bind(tls);
  const nativeRequest = https.request.bind(https), nativeLookup = dns.lookup.bind(dns);
  const ports = new Set(), sockets = new Set(), servers = [];
  const track = server => {
    servers.push(server);
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    server.on('tlsClientError', () => {});
    return server;
  };
  async function listen(server) {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    ports.add(server.address().port); return server.address().port;
  }
  const local = options => options && ['127.0.0.1','localhost'].includes(options.host || options.hostname) && ports.has(Number(options.port));
  const deny = () => { throw Error('Non-loopback fixture network forbidden'); };
  // Fail closed before provider modules load. Production target is reachable ONLY
  // over the tested proxy agent; the proxy itself maps its one allowed target locally.
  net.connect = net.createConnection = (options,...args) => local(options) ? nativeConnect(options,...args) : deny();
  tls.connect = (options,...args) => {
    if (options.socket) {
      assert.equal(options.servername,'api.openai.com');
      assert.equal(options.rejectUnauthorized,true);
      return nativeTls(options,...args);
    }
    assert.equal(options.rejectUnauthorized,true);
    return local(options) ? nativeTls(options,...args) : deny();
  };
  dns.lookup = (host,...args) => ['localhost','127.0.0.1'].includes(host) ? nativeLookup(host,...args) : deny();
  dns.resolve = deny; global.fetch = deny;
  https.request = (options,...args) => {
    assert.equal(options.hostname,'api.openai.com'); assert.equal(options.port,443);
    assert.ok(options.agent); assert.equal(options.rejectUnauthorized,true);
    return nativeRequest(options,...args);
  };
  https.get = deny; http.request = http.get = deny;
  const { createRuntimeLoader } = require('../lib/openai-images-config');
  const { createImageClient, prepareRequest } = require('../lib/openai-images');
  const png = await sharp({create:{width:32,height:32,channels:3,background:'#abc'}}).png().toBuffer();
  let upstreamCalls = 0, connectCalls = 0;
  const key = fs.readFileSync(path.join(dir,'valid.key'));
  const certificate = fs.readFileSync(path.join(dir,'valid.crt'));
  const upstream = track(https.createServer({key,cert:certificate},(req,res) => {
    upstreamCalls++;
    assert.equal(req.url,'/v1/images/generations'); assert.equal(req.method,'POST');
    assert.equal(req.headers.authorization,'Bearer synthetic-local-only');
    const chunks=[];
    req.on('data',chunk => chunks.push(chunk));
    req.on('end',() => {
      const body=JSON.parse(Buffer.concat(chunks));
      assert.equal(body.model,'gpt-image-2.5-flare'); assert.equal(body.response_format,undefined);
      res.writeHead(200,{'Content-Type':'application/json','x-request-id':'local-request'});
      res.end(JSON.stringify({data:[{b64_json:png.toString('base64')}],usage:{input_tokens:2,input_tokens_details:{text_tokens:2,image_tokens:0},output_tokens:196,total_tokens:198}}));
    });
  }));
  const wrong = track(https.createServer({key:fs.readFileSync(path.join(dir,'wrong.key')),cert:fs.readFileSync(path.join(dir,'wrong.crt'))},() => {
    throw Error('Wrong-name TLS server must not receive an authorized HTTP request');
  }));
  try {
    const upstreamPort=await listen(upstream), wrongPort=await listen(wrong);
    let destination=upstreamPort;
    function handleConnect(req,client,head) {
      connectCalls++; assert.equal(req.url,'api.openai.com:443');
      assert.equal(req.headers.authorization,undefined); // No API key in CONNECT.
      const remote=net.connect({host:'127.0.0.1',port:destination});
      sockets.add(remote);remote.on('close',()=>sockets.delete(remote));
      remote.on('error',()=>client.destroy()); client.on('error',()=>remote.destroy());
      remote.once('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);client.pipe(remote);remote.pipe(client);});
      client.on('close',()=>remote.destroy());remote.on('close',()=>client.destroy());
    }
    const plain=track(http.createServer()); plain.on('connect',handleConnect);
    const secure=track(https.createServer({key,cert:certificate}));secure.on('connect',handleConnect);
    const wrongProxy=track(https.createServer({key:fs.readFileSync(path.join(dir,'wrong.key')),cert:fs.readFileSync(path.join(dir,'wrong.crt'))}));
    wrongProxy.on('connect',()=>assert.fail('Wrong-name HTTPS proxy must not receive CONNECT'));
    const plainPort=await listen(plain), securePort=await listen(secure), wrongProxyPort=await listen(wrongProxy);
    const options={model:'gpt-image-2.5-flare',quality:'low',width:1024,height:1024,prompt:'synthetic local fixture'};
    for(const proxyUrl of [`http://127.0.0.1:${plainPort}`,`https://localhost:${securePort}`]) {
      const file=path.join(dir,'runtime.json');fs.writeFileSync(file,JSON.stringify({apiKey:'synthetic-local-only',proxyUrl}),{mode:0o600});
      const runtime=createRuntimeLoader(file)();assert.equal(runtime.configured,true);assert.equal(runtime.ready,false);
      const client=createImageClient(runtime), result=await client.dispatch(await prepareRequest(options));
      assert.equal(result.ok,true);assert.equal(result.delivery,'complete');assert.equal(result.usage.state,'complete');
      assert.equal(result.usage.providerCostUsdMicros,5890);assert.equal(result.requestId,'local-request');
      assert.deepEqual(result.images[0].bytes,png);
    }
    assert.equal(upstreamCalls,2);assert.equal(connectCalls,2);
    destination=wrongPort;
    const file=path.join(dir,'wrong-runtime.json');fs.writeFileSync(file,JSON.stringify({apiKey:'synthetic-local-only',proxyUrl:`http://127.0.0.1:${plainPort}`}),{mode:0o600});
    const result=await createImageClient(createRuntimeLoader(file)()).dispatch(await prepareRequest(options));
    assert.equal(result.ok,false);assert.equal(result.certainty,'unknown');
    assert.equal(upstreamCalls,2);assert.equal(connectCalls,3); // No retries or direct fallback.
    const proxyFile=path.join(dir,'wrong-proxy-runtime.json');fs.writeFileSync(proxyFile,JSON.stringify({apiKey:'synthetic-local-only',proxyUrl:`https://localhost:${wrongProxyPort}`}),{mode:0o600});
    const proxyResult=await createImageClient(createRuntimeLoader(proxyFile)()).dispatch(await prepareRequest(options));
    assert.equal(proxyResult.ok,false);assert.equal(proxyResult.certainty,'unknown');
    assert.equal(upstreamCalls,2);assert.equal(connectCalls,3);
    console.log('PASS real loopback HTTP/HTTPS CONNECT, verified target and proxy TLS, rejected trusted wrong-name certificates on both hops, usage and no retry/fallback');
  } finally {
    for(const socket of sockets) socket.destroy();
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
  }
}

if(process.argv[2]==='--fixture') {
  fixture(process.argv[3]).catch(error=>{console.error(error.stack);process.exitCode=1;});
} else {
  require('node:test')('OpenAI adapter uses real loopback HTTP/HTTPS CONNECT and verifies target TLS', {timeout:30000}, async () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'openai-local-tls-'));
    try {
      for(const [name,san] of [['valid','DNS:api.openai.com,DNS:localhost,IP:127.0.0.1'],['wrong','DNS:not-openai.invalid']]) {
        execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,name+'.key'),'-out',path.join(dir,name+'.crt'),'-days','1','-subj','/CN=local-only-fixture','-addext','subjectAltName='+san],{stdio:'ignore',timeout:10000});
      }
      const ca=path.join(dir,'ca.pem');fs.writeFileSync(ca,fs.readFileSync(path.join(dir,'valid.crt'))+fs.readFileSync(path.join(dir,'wrong.crt')));
      for (const tlsOverride of [undefined,'0']) {
        const result=await promisify(execFile)(process.execPath,[__filename,'--fixture',dir],{env:{PATH:process.env.PATH,HOME:dir,NODE_EXTRA_CA_CERTS:ca,...(tlsOverride ? {NODE_TLS_REJECT_UNAUTHORIZED:tlsOverride} : {})},timeout:20000,maxBuffer:64000});
        assert.match(result.stdout,/PASS real loopback/);
      }
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  });
}
