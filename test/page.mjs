import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

test("Music in Roam preferences", { timeout: 180000 }, async () => {
	const page = await openPage(
		{
			plugins: [
				process.env.MUSIC_PLUGIN ?? process.cwd(),
				...(process.env.VOICE_PLUGIN ? [process.env.VOICE_PLUGIN] : []),
				TEST_MODEL_PROVIDER,
			],
			as: owner,
			viewport: PHONE,
			ownServer: "private music library",
			colorScheme: "dark",
		},
		context,
	);
	const b = page.browser;
	const wait = async (expression) => {
		for (let i = 0; i < 100; i++) {
			if (await b.evaluate(`Boolean(${expression})`)) return;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw Error(`Timed out: ${expression}. ${await b.evaluate("document.body.innerText.slice(-500)")}`);
	};
	try {
		const { server, as: by } = page;
		const pi = (await thingsStore(server.host, context)).pi;
		const provider = await testModelProvider(
			server,
			{
				workspace: pi,
				by,
				script: [
					callAnswer("speech_music", { cmd: "pause" }),
					callAnswer("codemode", {
						code: `
       const options=await tools.music__search({text:'Unrelated'});
       if(options.facets.type.length!==2)throw Error('missing facets');
       const selected=await tools.music__search({text:'Unrelated',type:'mp3'});
       const files=await tools.music__search({text:'Silence',sort:'title'});
       const edit=await tools.music__queue({cmd:'replace',ids:[files.entries[1].id,selected.entries[0].id,files.entries[0].id]});
       const queue=await tools.music__queue({cmd:'inspect'});
       if(queue.phase!=='idle'||queue.total!==3||queue.entries[1].id!==selected.entries[0].id)throw Error('wrong queue');
       return await tools.music__queue({cmd:'move',position:1,to:2,revision:queue.revision});
      `,
					}),
					"done",
				],
			},
			context,
		);
		const { workspace: session } = await server.host.root(
			async (c) =>
				makeWorkspace(
					await c.get(Things, {}),
					SessionWorkspace,
					{
						workspace: pi,
						by: { kind: "person", person: by.person },
						name: "Personal",
						input: { model: { provider, model: "faux-1", thinking: "off" } },
					},
					c,
				),
			context,
		);
		await page.open(`/w/${pi}/${session}?modal=pi.chrome.me/music`);
		await wait(`document.querySelector('[data-music="setup"]')`);
		assert.ok(await b.evaluate(`document.querySelector('[data-music] select').textContent.includes('Dropbox')`));
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/settings.png`);
		await b.evaluate(`(()=>{
         const set=(input,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}))};
         window.musicSet=set;
         set(document.querySelector('[data-music] select'),'dropbox');
        })()`);
		await wait(`document.querySelector('[data-music] input:not([type=file]):not([type=checkbox])')`);
		assert.equal(
			await b.evaluate(
				`document.querySelectorAll('[data-music] input:not([type=file]):not([type=checkbox])').length`,
			),
			1,
		);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/dropbox.png`);
		assert.equal(await b.evaluate(`document.querySelector('[data-music] input[type=checkbox]').checked`), false);
		await b.click("[data-music] input[type=checkbox]");
		await b.evaluate(
			`window.musicSet(document.querySelector('[data-music] input:not([type=file]):not([type=checkbox])'),'testapp')`,
		);
		await b.evaluate(
			`Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent==='Continue').click()`,
		);
		await wait(`document.querySelector('[data-music] input[type=password]')`);
		assert.equal(
			await b.evaluate(
				`new URL(document.querySelector('[data-music] a').href).searchParams.get('token_access_type')`,
			),
			"offline",
		);
		await b.evaluate(`(()=>{
         window.priorFetch=window.fetch;
         window.reads=[];
         window.fetch=async (input,init)=>{
           const u=new URL(input,location.origin);
           if(u.origin===location.origin)return window.priorFetch(input,init);
           if(u.origin!=='https://api.dropboxapi.com')throw Error('unexpected request');
           if(u.pathname==='/oauth2/token')return Response.json({refresh_token:'fake-offline-credential',access_token:'synthetic',expires_in:14400,scope:'files.metadata.read files.content.read'});
           if(u.pathname!=='/2/files/list_folder')throw Error('unexpected endpoint');
           window.reads.push(JSON.parse(init.body).path);
           return Response.json({entries:window.reads.length===1?[]:[{'.tag':'file',rev:'a000000001',name:'Fixture.wav',size:3}],has_more:false});
         };
         document.querySelector('[data-music] input[type=password]').value='synthetic';
         Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent==='Confirm App folder and connect').click();
        })()`);
		await wait(`document.querySelector('[data-music="empty"]')`);
		await b.click('[data-music="empty"] button');
		await wait(`document.querySelector('[data-music="player"]')`);
		assert.deepEqual(await b.evaluate("window.reads"), ["", ""]);
		const ui = (label) =>
			`Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent===${JSON.stringify(label)})`;
		await wait(ui("Forget Dropbox"));
		await b.evaluate(`${ui("Refresh Dropbox")}.click()`);
		await wait(`window.reads.length===3`);
		await b.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `(()=>{
    const original=window.fetch;window.restored=0;window.listed=0;window.sound=0;window.Audio=class {constructor(){window.sound++}};
    window.fetch=async(input,init)=>{
     const url=new URL(input instanceof Request?input.url:input,location.origin);
     if(url.origin===location.origin)return original(input,init);
     if(url.origin!=='https://api.dropboxapi.com')throw Error('unexpected host');
     if(url.pathname==='/oauth2/token'){
      if(init.body.get('grant_type')!=='refresh_token'||init.body.get('refresh_token')!=='fake-offline-credential'||init.body.get('client_id')!=='testapp')throw Error('bad renewal');
      window.restored++;
      if(window.expired)return Response.json({error:'invalid_grant'},{status:400});
      return Response.json({access_token:'synthetic-next',expires_in:14400});
     }
     if(url.pathname!=='/2/files/list_folder'||init.headers.get('Authorization')!=='Bearer synthetic-next'||JSON.parse(init.body).path!=='')throw Error('bad list');
     window.listed++;
     return Response.json({entries:[{'.tag':'file',rev:'a000000002',name:'Reloaded.wav',size:12}],has_more:false});
    };
   })()`,
		});
		const named = (name) =>
			`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(name)})`;
		const request = join(server.dataDir, "server", "anulman.music-duck-on.json");
		const id = randomUUID();
		const receipt = `${request}.${id}.receipt`;
		const issue = (person) =>
			writeFileSync(
				request,
				JSON.stringify({
					id,
					until: Date.now() + 120000,
					owner: createHash("sha256").update(person).digest("hex"),
				}),
			);
		const duck = `document.querySelector('[data-speech] button')?.getAttribute('aria-checked')`;
		issue("different-person");
		const path = `/w/${pi}/${session}?modal=pi.chrome.me/music`;
		await page.open(path);
		await wait(`document.querySelector('[data-music="player"]')?.innerText.includes('Reloaded')`);
		await wait(`${duck}===${JSON.stringify(String(!!process.env.VOICE_PLUGIN))}`);
		assert.equal(existsSync(receipt), false);
		issue(by.person);
		await page.open(path);
		await wait(`${duck}==='true'`);
		for (let i = 0; i < 50 && !existsSync(receipt); i++) await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(JSON.parse(readFileSync(receipt, "utf8")), { saved: true, enabled: !!process.env.VOICE_PLUGIN });
		await page.open(path);
		await wait(`${duck}==='true'`);
		assert.deepEqual(await b.evaluate("[window.restored,window.listed,window.sound]"), [1, 1, 0]);
		assert.equal(await b.evaluate(`document.body.innerText.includes('Revoke music access')`), false);
		assert.equal(
			await b.evaluate(`JSON.stringify([localStorage,sessionStorage]).includes('fake-offline-credential')`),
			false,
		);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/restored.png`);
		await b.evaluate(
			`dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))`,
		);
		await wait(`window.restored===2&&window.listed===2&&document.querySelector('[data-music="player"]')`);
		assert.equal(await b.evaluate("window.sound"), 0);
		await wait(`${duck}==='true'`);
		await b.click("[data-voice-options] summary");
		await wait(`document.querySelector('[data-lock-screen]')?.getAttribute('aria-checked')==='true'`);
		await b.click("[data-lock-screen]");
		await wait(`document.querySelector('[data-lock-screen]')?.getAttribute('aria-checked')==='false'`);
		await b.click("[data-speech] button");
		await wait(`${duck}==='false'`);
		await page.open(path);
		await wait(`${duck}==='false'`);
		await wait(`document.querySelector('[data-lock-screen]')?.getAttribute('aria-checked')==='false'`);
		assert.equal(await b.evaluate("window.sound"), 0);

		await page.open(path);
		await wait(named("Allow music access"));
		const rememberBox = `Array.from(document.querySelectorAll('label')).find(n=>n.textContent.includes('Remember for this chat'))?.querySelector('input')`;
		await wait(rememberBox);
		assert.equal(await b.evaluate(`${rememberBox}.checked`), false);
		await b.evaluate(`${rememberBox}.click()`);
		await b.evaluate(`${named("Allow music access")}.click()`);
		await wait(named("Revoke music access"));
		await wait(`document.body.innerText.includes('remembered here')`);
		assert.equal(await b.evaluate("window.sound"), 0);
		await page.open(path);
		await wait(named("Revoke music access"));
		assert.equal(await b.evaluate("window.sound"), 0);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/remembered-access.png`);
		await b.evaluate(`${named("Revoke music access")}.click()`);
		await wait(named("Allow music access"));
		await page.open(path);
		await wait(rememberBox);
		assert.equal(await b.evaluate(`${rememberBox}.checked`), false);
		assert.equal(await b.evaluate(`!!${named("Revoke music access")}`), false);
		await page.open(path);
		await wait(`document.querySelector('[data-music="player"]')`);
		await b.evaluate(`${ui("Disconnect")}.click()`);
		await wait(ui("Reconnect Dropbox"));
		await b.evaluate(`window.expired=true;${ui("Reconnect Dropbox")}.click()`);
		await wait(`document.body.innerText.includes('authorization expired')`);
		await b.evaluate(
			`(()=>{const el=document.querySelector('[data-music] select');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,'dropbox');el.dispatchEvent(new Event('change',{bubbles:true}))})()`,
		);
		await wait(
			`document.querySelector('[data-music] input:not([type=file]):not([type=checkbox])')?.value==='testapp'`,
		);
		await page.open(path);
		await wait(`document.querySelector('[data-music="player"]')`);
		await b.evaluate(`${ui("Forget Dropbox")}.click()`);
		await wait(`document.querySelector('[data-music="setup"]')&&!${ui("Forget Dropbox")}`);
		await page.open(path);
		await wait(`document.querySelector('[data-music="setup"]')`);
		assert.equal(await b.evaluate("window.restored"), 0);
		await b.evaluate(
			`window.musicSet=(input,value)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))}`,
		);
		const state = `document.querySelector('[data-music] output')?.textContent`;
		await b.evaluate(`(()=>{
    const data=new DataTransfer();
    window.plays=0;
    window.Audio=class extends EventTarget {
     duration=125;time=0;paused=true;
     get currentTime(){return this.time}
     set currentTime(value){this.time=value;this.dispatchEvent(new Event("timeupdate"))}
     async play(){this.paused=false; window.plays++;this.onplaying?.();}
     pause(){this.paused=true;this.onpause?.()}
     removeAttribute(){}
     load(){}
    };
    for(const name of ['Silence one.wav','Silence two.wav','Unrelated.flac','Unrelated.mp3'])data.items.add(new File([new Uint8Array(24)],name,{type:'audio/'+name.split('.').pop()}));
    const input=document.querySelector('[data-music] input[type=file]');
    input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
		await wait(`document.querySelector('[data-music="player"]')`);
		await b.evaluate(`window.musicSet(document.querySelector('input[aria-label="Search music"]'),'Silence')`);
		const press = async (name) => {
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent===${JSON.stringify(name)}).id='music-test'`,
			);
			await b.click("#music-test");
			await b.evaluate(`document.getElementById('music-test')?.removeAttribute('id')`);
		};
		await wait(`document.querySelector('[data-music]').innerText.includes('Play 2')`);
		await press("Play 2");
		await wait(`${state}==='Playing'`);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/player.png`);
		await press("Queue (2)");
		await wait(`document.querySelector('[aria-label="Move Silence two up"]')`);
		await b.click('[aria-label="Move Silence two up"]');
		await wait(
			`document.querySelector('[data-music] button[aria-label^="Move"]')?.getAttribute('aria-label')==='Move Silence two up'`,
		);
		await b.click('[aria-label="Move Silence two down"]');
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/queue.png`);
		await press("Talk");
		await wait(`${state}==='Paused for conversation'`);
		await press("Resume");
		await wait(`${state}==='Playing'`);
		await press("Next");
		await wait(`document.querySelector('[data-music] strong').textContent==='Silence two' && ${state}==='Playing'`);
		await wait(named("Allow music access"));
		await b.evaluate(`${named("Allow music access")}.click()`);
		await wait(named("Revoke music access"));
		const range = `document.querySelector('[data-now-playing="full"] input')`;
		await wait(`${range}?.max==='125'`);
		await b.evaluate(`musicSet(${range},'27')`);
		await wait(`${range}.getAttribute('aria-valuetext')==='0:27 of 2:05'`);
		await b.evaluate(
			`(()=>{const url=new URL(location.href);url.searchParams.delete('modal');history.pushState({},'',url);dispatchEvent(new PopStateEvent('popstate'));})()`,
		);
		await wait(`document.querySelector('[data-music-toggle="playing"]')&&!document.querySelector('[data-music]')`);
		assert.equal(
			await b.evaluate(`!!${named("Revoke music access")}||!!document.querySelector('[data-music-popup]')`),
			false,
		);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/composer.png`);
		await b.click("[data-music-toggle]");
		await wait(`document.querySelector('[data-music-popup] input')?.value==='27'`);
		await new Promise((r) => setTimeout(r, 350));
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/popup.png`);
		const bounds = await b.evaluate(
			`document.querySelector('[data-music-popup] input').getBoundingClientRect().toJSON()`,
		);
		const drag = (type, x, buttons) =>
			b.call("Input.dispatchMouseEvent", {
				type,
				x: bounds.x + x * bounds.width,
				y: bounds.y + 12,
				button: "left",
				buttons,
				clickCount: 1,
			});
		await drag("mousePressed", 0.23, 1);
		await drag("mouseMoved", 0.69, 1);
		await drag("mouseReleased", 0.69, 0);
		await wait(`Number(document.querySelector('[data-music-popup] input')?.value)>75`);
		await b.call("Input.dispatchKeyEvent", {
			type: "keyDown",
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 27,
		});
		await wait(`!document.querySelector('[data-music-popup]')`);
		await wait(`document.activeElement?.hasAttribute('data-music-toggle')`);
		await b.click("[data-music-toggle]");
		await wait(`document.querySelector('[data-music-popup]')`);
		await b.call("Input.dispatchMouseEvent", {
			type: "mousePressed",
			x: 42,
			y: 231,
			button: "left",
			buttons: 1,
			clickCount: 1,
		});
		await b.call("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			x: 42,
			y: 231,
			button: "left",
			buttons: 0,
			clickCount: 1,
		});
		await wait(`!document.querySelector('[data-music-popup]')`);
		await b.click("[data-music-toggle]");
		await wait(`document.querySelector('[data-music-popup]')`);

		await b.click("[data-music-toggle]");
		await wait(`!document.querySelector('[data-music-popup]')`);
		const plays = await b.evaluate("window.plays");
		await server.host.root(
			async (c) =>
				(await c.get(SessionControl, { session })).send(
					{
						text: "Pause then build the requested synthetic queue without starting it",
						author: by,
						requestId: "test",
					},
					c,
				),
			context,
		);
		await wait(
			`!${named("Pause")} && !document.querySelector('[data-music]') && !document.body.innerText.includes('Silence two')`,
		);
		await wait(`document.body.innerText.includes('done')`);
		assert.equal(await b.evaluate("window.plays"), plays);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/agent.png`);
		await b.click("[data-music-toggle]");
		await wait(named("Music settings"));
		await b.evaluate(`${named("Music settings")}.click()`);
		await wait(named("Revoke music access"));
		await b.evaluate(`${named("Revoke music access")}.click()`);
		await wait(named("Allow music access"));
		await wait(`document.querySelector('[data-music]')?.innerText.includes('Queue (3)')`);
		await press("Queue (3)");
		await wait(`document.querySelector('[aria-label="Move Silence two up"]')`);
		assert.deepEqual(
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music] button[aria-label^="Remove "]')).map(b=>b.getAttribute('aria-label'))`,
			),
			["Remove Silence two", "Remove Silence one", "Remove Unrelated"],
		);
		await press("Start queue");
		await wait(`${state}==='Playing'`);
		await press("Pause");
		await wait(`${state}==='Paused'`);
		await press("Disconnect");
		await wait(`document.querySelector('[data-music="setup"]')`);
		assert.equal(await b.evaluate(`document.body.innerText.includes('Silence')`), false);
	} finally {
		await page.close(context);
	}
});
