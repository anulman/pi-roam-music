import assert from "node:assert/strict";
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

const plugin = process.env.MUSIC_PLUGIN ?? process.cwd();
const { setLevel } = await import(`${plugin}/duck.ts`);
for (const [name, source] of [
	["absent", null],
	["incompatible", process.env.VOICE_BASELINE],
	["ready", process.env.VOICE_PLUGIN],
]) {
	if (source === undefined) continue;
	test(`Pi Speech ${name}`, { timeout: 180000 }, async () => {
		const page = await openPage(
			{
				plugins: [plugin, TEST_MODEL_PROVIDER, ...(source ? [source] : [])],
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
						callAnswer("codemode", {
							code: `
 const files=await tools.music__search({sort:'title'});
 const edit=await tools.music__queue({cmd:'replace',ids:files.entries.map(e=>e.id)});
 return tools.music__queue({cmd:'start',revision:edit.revision,position:1});
 `,
						}),
						"synthetic finished",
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
			await b.call("Page.addScriptToEvaluateOnNewDocument", {
				source: `if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>{throw Error('mic forbidden')};`,
			});
			await page.open(`/w/${pi}/${session}?modal=pi.chrome.me/music`);
			await wait(`document.querySelector('[data-music="setup"]')`);
			const status = `document.querySelector('[data-speech]')`;
			await wait(`${status}?.dataset.speech===${JSON.stringify(name)}`);
			if (process.env.MUSIC_SHOTS) await b.screenshot(`${process.env.MUSIC_SHOTS}/${name}.png`);
			const files = async () => {
				await b.evaluate(`(()=>{
 const files=new DataTransfer();for(const name of ['One.wav','Two.wav','Zulu.wav'])files.items.add(new File(['synthetic'],name,{type:'audio/wav'}));
 const input=document.querySelector('[data-music] input[type=file]');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
 })()`);
			};
			await files();
			await wait(`${status}?.querySelector('button') && ${status}?.dataset.speech===${JSON.stringify(name)}`);
			if (name !== "ready") {
				assert.ok(
					await b.evaluate(
						`${status}.querySelector('button').disabled && ${status}.innerText.includes('Plugins')`,
					),
				);
				await b.evaluate(
					`dispatchEvent(new CustomEvent('pip:voice-capability:v1',{detail:{version:1,available:true}}))`,
				);
				assert.equal(await b.evaluate(`${status}.querySelector('button').disabled`), true);
				return;
			}
			await wait(`${status}.querySelector('button').getAttribute('aria-checked')==='true'`);
			await b.click("[data-voice-options] summary");
			await b.click("[data-speech] button");
			await wait(`${status}.querySelector('button').getAttribute('aria-checked')==='false'`);
			await b.click("[data-speech] button");
			await wait(`${status}.innerText.includes('normal volume')`);
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent==='Disconnect').click()`,
			);
			await wait(`document.querySelector('[data-music="setup"]')`);
			await files();
			await wait(`${status}.innerText.includes('normal volume')`);
			await page.open(`/w/${pi}/${session}?modal=pi.chrome.me/music`);
			await wait(`document.querySelector('[data-music="setup"]')`);
			const instrument = async () =>
				b.evaluate(`(()=>{
 window.links=0;window.starts=0;window.stops=0;
 const link=AudioContext.prototype.createMediaElementSource;
 AudioContext.prototype.createMediaElementSource=function(audio){window.links++;return link.call(this,audio)};
 const gain=AudioContext.prototype.createGain;
 AudioContext.prototype.createGain=function(){window.testContext=this;window.testGain=gain.call(this);return window.testGain};
 window.Audio=class { constructor(){
 const audio=document.createElement('audio');window.element=audio;
 Object.defineProperties(audio,{ended:{value:false,writable:true},paused:{value:true,writable:true},src:{value:'',writable:true}});
 audio.play=async()=>{audio.ended=false;if(window.blocked)throw new DOMException('tap','NotAllowedError');window.starts++;audio.paused=false;audio.onplaying?.()};
 audio.pause=()=>{window.stops++;audio.paused=true;audio.onpause?.()};
 audio.load=()=>{};return audio;
 }};
 window.say=(userSpeaking=false,assistantAudible=false)=>dispatchEvent(new CustomEvent('pip:voice-activity:v1',{detail:{userSpeaking,assistantAudible}}));
 })()`);
			await instrument();
			await files();
			await wait(`${status}.innerText.includes('normal volume')`);
			await b.evaluate(
				`Array.from(document.querySelectorAll('[data-music] button')).find(b=>b.textContent==='Play 3').click()`,
			);
			await wait(
				`window.starts===1||document.querySelector('[data-music] output')?.textContent.includes('Tap Play')`,
			);
			if (await b.evaluate("window.starts===0")) {
				assert.ok(
					await b.evaluate(
						`document.querySelector('[data-music] output').textContent.includes('Audio route suspended')`,
					),
				);
				await b.click("[data-music] section button");
				console.log("Restored graph required trusted tap; synthetic Play gesture delivered.");
			}
			await wait(
				`window.starts===1&&window.testContext.state==="running"&&document.querySelector("[data-music] output").textContent==="Playing"`,
			);
			await b.evaluate(
				`(async()=>{Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});document.dispatchEvent(new Event('visibilitychange'));await window.testContext.suspend();await new Promise(r=>setTimeout(r,450));if(window.testContext.state!=='suspended')throw Error('hidden resume');delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('focus'))})()`,
			);
			await wait(`window.testContext.state==='running'`);
			assert.deepEqual(await b.evaluate("[window.links,window.starts,window.stops]"), [1, 1, 0]);
			await b.evaluate(
				`(()=>{const c=window.testContext;Object.defineProperty(c,'state',{value:'interrupted',configurable:true});c.dispatchEvent(new Event('statechange'));})()`,
			);
			await wait(`document.querySelector('[data-music] output')?.textContent.includes('Waiting for system audio')`);
			await b.evaluate(`document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('focus'))`);
			await new Promise((r) => setTimeout(r, 450));
			assert.deepEqual(await b.evaluate("[window.links,window.starts,window.stops]"), [1, 1, 0]);
			await b.evaluate(`delete window.testContext.state;window.testContext.dispatchEvent(new Event('statechange'))`);
			await wait(`document.querySelector('[data-music] output')?.textContent==='Playing'`);
			assert.deepEqual(await b.evaluate("[window.links,window.starts,window.stops]"), [1, 1, 0]);
			console.log("Synthetic interrupted graph returned without pause, replay or source replacement");
			await b.evaluate("window.say(true)");
			await new Promise((r) => setTimeout(r, 100));
			assert.ok(await b.evaluate("window.testGain.gain.value>0.99"));
			await b.evaluate(`(()=>{
 Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
 document.dispatchEvent(new Event('visibilitychange'));
 window.finish=()=>{const a=window.element;a.paused=true;a.ended=true;a.onpause?.();a.onended?.()};
 const first=window.element.onended;window.finish();first();
 })()`);
			await wait(`window.starts===1&&document.querySelector('[data-now-playing] strong')?.innerText==='Two'`);
			await b.evaluate(
				`delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('focus'))`,
			);
			assert.equal(await b.evaluate("window.starts"), 1);
			await b.click("[data-music] section button");
			await wait(`window.starts===2`);
			await b.evaluate(`window.blocked=true;window.finish()`);
			await wait(`document.querySelector('[data-music] output').textContent.includes('Tap Play')`);
			assert.deepEqual(
				await b.evaluate(
					'[window.links,window.starts,document.querySelector("[data-now-playing] strong").textContent]',
				),
				[1, 2, "Zulu"],
			);
			await b.evaluate(
				`delete document.visibilityState;window.blocked=false;document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('focus'))`,
			);
			assert.equal(await b.evaluate("window.starts"), 2);
			await b.click("[data-music] section button");
			await wait(`window.starts===3`);
			await b.evaluate("window.finish()");
			await wait(`document.querySelector('[data-music] output').textContent==='Paused'`);
			assert.deepEqual(await b.evaluate("[window.links,window.starts]"), [1, 3]);
			const rendered = await b.evaluate(`(async()=>{
 const ctx=new OfflineAudioContext(1,48000,48000);
 const source=ctx.createConstantSource();source.offset.value=0.5;
 const node=ctx.createGain();source.connect(node);node.connect(ctx.destination);
 const step=${setLevel.toString()};step(node.gain,true,0.1);step(node.gain,false,0.35);step(node.gain,true,0.4);step(node.gain,false,0.5);
 source.start();const data=(await ctx.startRendering()).getChannelData(0);
 let min=1,delta=0;for(let i=1;i<data.length;i++){min=Math.min(min,data[i]);delta=Math.max(delta,Math.abs(data[i]-data[i-1]))}
 return [min,delta,data[0],data.at(-1)];
 })()`);
			assert.ok(
				rendered[0] > 0.095 &&
					rendered[0] < 0.105 &&
					rendered[1] < 0.002 &&
					rendered[2] === 0.5 &&
					rendered[3] > 0.495,
				JSON.stringify(rendered),
			);
			console.log("offline [minimum,largest adjacent change,initial,final]", rendered);
			await page.open(`/w/${pi}/${session}?modal=pi.chrome.me/music`);
			await wait(`document.querySelector('[data-music="setup"]')`);
			await instrument();
			await files();
			await wait(`${status}.innerText.includes('normal volume')`);
			const button = (label) =>
				`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)})`;
			await wait(button("Allow music access"));
			await b.evaluate(`${button("Allow music access")}.click()`);
			await wait(button("Revoke music access"));
			await b.evaluate(
				`Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'))`,
			);
			await server.host.root(
				async (c) =>
					(await c.get(SessionControl, { session })).send(
						{ text: "Start the second synthetic cue", author: by, requestId: "cold" },
						c,
					),
				context,
			);
			await wait(`document.body.innerText.includes('Return to Pi and tap Play')`);
			assert.deepEqual(await b.evaluate("[window.starts,window.links,!!window.testContext]"), [0, 0, false]);
			await b.evaluate(
				`delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('focus'))`,
			);
			await wait(button("Play"));
			assert.equal(await b.evaluate("window.starts"), 0);
			await b.evaluate(`${button("Play")}.id='cold-tap'`);
			await b.click("#cold-tap");
			await wait(`window.starts===1&&document.body.innerText.includes('Two')`);
			assert.deepEqual(await b.evaluate("[window.links,window.starts]"), [1, 1]);
			console.log(
				"Hidden scripted worker start after reload: no graph or media start, foreground tap plays selected cue once",
			);
		} finally {
			await page.close(context);
		}
	});
}
