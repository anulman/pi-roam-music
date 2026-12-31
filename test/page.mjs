import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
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
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { AccessOffer } from "../commands/contract.ts";
import { untrustedAudio } from "./untrusted-audio.mjs";

test("Music sources, chat consent and player in Roam", { timeout: 180000 }, async () => {
	const page = await openPage(
		{
			plugins: [
				process.env.MUSIC_PLUGIN ?? process.cwd(),
				untrustedAudio,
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
					callAnswer("music_access", {}),
					"Access requested",
					callAnswer("music_access", {}),
					"Second request",
					callAnswer("music_access", {}),
					"Third request",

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
		assert.deepEqual(
			await b.evaluate(`Array.from(document.querySelectorAll('[data-music] select option'), el=>el.value)`),
			["", "local", "dropbox"],
		);
		assert.equal(await b.evaluate(`document.querySelector('[data-music] input, [data-music] button')===null`), true);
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
		const chat = `/w/${pi}/${session}`;
		const path = `${chat}?modal=pi.chrome.me/music`;
		const press = async (name, scope = "[data-music-popup]") => {
			const button = `Array.from(document.querySelectorAll('${scope} button')).find(b=>b.textContent===${JSON.stringify(name)})`;
			await wait(button);
			await b.evaluate(`${button}.id='music-test'`);
			await b.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))`);
			await b.click("#music-test");
			await b.evaluate(`document.getElementById('music-test')?.removeAttribute('id')`);
		};
		const offers = server.host.references(AccessOffer);
		const request = async (requestId, previous = new Set()) => {
			await until(
				offers,
				(refs) => {
					const here = refs.filter((ref) => ref.params.session === session && ref.params.conversation === "1");
					return here.length === 1 && here[0].principal?.person === by.person && !previous.has(here[0].params.tab);
				},
				within("one live library card receiver in this chat", context),
			);
			await server.host.root(
				async (c) =>
					(await c.get(SessionControl, { session })).send(
						{ text: "Request music access", author: by, requestId },
						c,
					),
				context,
			);
			await wait(named("Allow library access"));
			await b.evaluate(`${named("Allow library access")}.click()`);
			assert.equal(await b.evaluate(`!!${named("Revoke library access")}`), false);
		};
		const openPlayer = async () => {
			await wait(`document.querySelector('[data-music-toggle]')`);
			await b.click("[data-music-toggle]");
			await wait(`document.querySelector('[data-music-popup]')`);
			assert.equal(await b.evaluate(`!!document.querySelector('[data-music-popup] [role=switch]')`), false);
		};
		const settings = async () => {
			assert.doesNotMatch(
				await b.evaluate(`document.querySelector('[data-music-popup]').innerText`),
				/Revoke|Music settings|Import private|Queue restored|No tracks in this session|remembered for/,
			);
			await b.click("[data-music-toggle]");
			await wait(`!document.querySelector('[data-music-popup]')`);
			await b.evaluate(
				`(()=>{history.pushState({},'',${JSON.stringify(path)});dispatchEvent(new PopStateEvent('popstate'));})()`,
			);
			await wait(`document.querySelector('[data-music]')`);
		};
		const sourceOnly = async () => {
			await wait(`document.querySelector('[data-music="player"]')`);
			assert.equal(
				await b.evaluate(
					`!!document.querySelector('[data-music] :is([role=switch],input,details,[data-now-playing],[data-music-access])')`,
				),
				false,
			);
			assert.doesNotMatch(
				await b.evaluate(`document.querySelector('[data-music]').innerText`),
				/Silence|Reloaded|Allow library|Queue/,
			);
		};
		await page.open(path);
		await sourceOnly();
		assert.deepEqual(await b.evaluate("[window.restored,window.listed,window.sound]"), [1, 1, 0]);
		assert.equal(await b.evaluate(`document.body.innerText.includes('Revoke library access')`), false);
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
		const previous = new Set(offers.value.map((ref) => ref.params.tab));
		await page.open(chat);
		await wait(`document.querySelector('[data-music-toggle]')`);
		await request("remember", previous);
		const rememberBox = "[data-music-access] input[type=checkbox]";
		await wait(`document.querySelector('${rememberBox}')`);
		assert.equal(await b.evaluate(`document.querySelector('${rememberBox}').checked`), false);
		await b.click(rememberBox);
		await press("Allow library access", "[data-music-access]");
		await wait(`document.body.innerText.includes('remembered for one chat')`);
		assert.equal(await b.evaluate("window.sound"), 0);
		await page.open(chat);
		await openPlayer();
		await settings();
		await wait(ui("Revoke library access"));
		assert.equal(await b.evaluate("window.sound"), 0);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/remembered-access.png`);
		await press("Revoke library access", "[data-music]");
		await wait(`!${named("Revoke library access")}`);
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
			`(()=>{const el=document.querySelector('[data-music] select');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,'local');el.dispatchEvent(new Event('change',{bubbles:true}))})()`,
		);
		await wait(`document.querySelector('[data-music] input[type=file]')`);
		await b.evaluate(`(()=>{
    const data=new DataTransfer();
    window.plays=0;
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){window.plays++; return play.call(this)};
    for(const name of ['Silence one.wav','Silence two.wav','Unrelated.flac','Unrelated.mp3'])data.items.add(new File([new Uint8Array(24)],name,{type:'audio/'+name.split('.').pop()}));
    const input=document.querySelector('[data-music] input[type=file]');
    input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
		await sourceOnly();
		assert.equal(await b.evaluate("window.plays"), 0);
		const closeSettings = async () => {
			await b.evaluate(
				`(()=>{history.pushState({},'',${JSON.stringify(chat)});dispatchEvent(new PopStateEvent('popstate'));})()`,
			);
			await wait(`!document.querySelector('[data-music]')`);
		};
		await closeSettings();
		await request("local");
		assert.equal(await b.evaluate(`!!document.querySelector('[data-music-access] input')`), false);
		if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/card.png`);
		await press("Allow library access", "[data-music-access]");
		await wait(named("Revoke library access"));
		assert.equal(await b.evaluate("window.plays"), 0);
		await press("Revoke library access", "[data-music-access]");
		await wait(`!${named("Revoke library access")}`);
		await request("regrant");
		await press("Allow library access", "[data-music-access]");
		await wait(named("Revoke library access"));
		assert.equal(await b.evaluate("window.plays"), 0);
		await openPlayer();
		await wait(
			`document.querySelector('[data-music-popup]')?.innerText.includes('Install or enable the matching Pi Roam Audio')`,
		);
		assert.equal(await b.evaluate(`!!${named("Play library from start")}`), false);
		assert.deepEqual(await b.evaluate("[window.plays,window.sound]"), [0, 0]);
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
		await openPlayer();
		await wait(`document.querySelector('[data-music-popup]')?.innerText.includes('Queue (3)')`);
		assert.deepEqual(
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music-popup] [data-queue-row] > button:first-child'),b=>b.textContent)`,
			),
			["1. Silence two", "2. Silence one", "3. Unrelated"],
		);
		assert.equal(await b.evaluate(`!!${named("Play")}`), false);
		assert.equal(
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music-popup] [data-queue-row] > button:first-child')).every(b=>b.disabled)`,
			),
			true,
		);
		await b.click("[data-music-popup] summary");
		await press("Clear queue");
		await wait(`!document.querySelector('[data-music-popup] details')`);
		await settings();
		await press("Revoke library access", "[data-music]");
		await wait(`!${ui("Revoke library access")}`);
		await sourceOnly();
		await press("Disconnect", "[data-music]");
		await wait(`document.querySelector('[data-music="setup"]')`);
		await closeSettings();
		await openPlayer();
		await wait(`document.querySelector('[data-music-popup]')?.innerText.includes('Connect library')`);
		assert.equal(
			await b.evaluate(
				`!!document.querySelector('[data-music-popup] :is([data-queue-row],[data-now-playing],[data-import])')`,
			),
			false,
		);
		assert.doesNotMatch(
			await b.evaluate(`document.querySelector('[data-music-popup]').innerText`),
			/Play library from start|Private queue|Silence|Unrelated/,
		);
		await press("Connect library");
		await wait(`document.querySelector('[data-music="setup"]')`);
	} finally {
		await page.close(context);
	}
});
