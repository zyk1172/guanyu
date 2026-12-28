import { loadPublicNewsPush, mergePublicNewsPush, readNewsPushForAudit, storeNewsPush } from '../lib/news-push';
import { authenticateNewsPush } from '../lib/news-push-settings';
import { PATCH as configurePush } from '../app/api/admin/news-push/route';
import sharp from 'sharp';
import { GET as pushedImage } from '../app/api/news/push-image/[ref]/route';
import { POST as parseArticle } from '../app/api/parse-url/route';
import { POST as ingestPush } from '../app/api/news/ingest/[provider]/route';
import { archiveNews, searchArchive } from '../lib/home-news-history';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {NextRequest} from 'next/server';
import {encode} from 'next-auth/jwt';
import {prisma} from '../lib/prisma';
import {RSS_SOURCE_CATALOG} from '../lib/rss-core.mjs';
import {getRssContext} from '../lib/rss-service';
import {FeedRefreshingError,homeNewsCacheKey,homeNewsPayload,readHomeSnapshot,refreshHomeSnapshot,type Snapshot} from '../lib/home-news-service';
import { GET as home, POST as refresh } from '../app/api/news/home/route';
import { AGENT_PUSH_SOURCE_ID, HOME_NEWS_REFRESH_MS, HOME_NEWS_RETENTION_MS, type HomeNewsResponse } from '../lib/home-news-types';
import {GET as image} from '../app/api/news/image/route';

async function main(){
 const users:string[]=[],keys:string[]=[],suffix=crypto.randomUUID();
 const originalDw=RSS_SOURCE_CATALOG.find(source=>source.id==='dw-news')!.feedUrl;
 try{
  for(const name of ['one','two']){
   const user=await prisma.user.create({data:{email:`home-news-${name}-${suffix}@example.test`,password:'!passwordless',proAccessExpiresAt:new Date(Date.now()+86400000),creditBalanceCents:10000,settings:{create:{rssFeedUrlsJson:JSON.stringify({catalogIds:['dw-news'],customFeeds:[{name:`Fixture ${name} ${suffix}`,url:'https://news.example/feed.xml'}]})}}}});users.push(user.id);
  }
  async function request(id?:string,locale='zh-CN'){
   return new NextRequest('http://localhost/api/news/home?locale='+locale,{headers:id?{cookie:'next-auth.session-token='+await encode({secret:process.env.NEXTAUTH_SECRET!,token:{id,sessionVersion:1}})}:{}});
  }
  const contexts=await Promise.all(users.map(async id=>getRssContext(await request(id))));
  assert.equal(RSS_SOURCE_CATALOG.find(source=>source.id==='dw-news')!.feedUrl,originalDw,'localization must not mutate the global source catalog');
  assert.ok(contexts[0].sources.find(source=>source.id==='dw-news')?.feedUrl.includes('rss-chi-all'));
  const english=await getRssContext(await request(users[0],'en-US'));assert.equal(english.sources.find(source=>source.id==='dw-news')?.feedUrl,originalDw);
  for(const context of contexts)keys.push(homeNewsCacheKey(context.sources,'zh-CN'));
  assert.notEqual(keys[0],keys[1],'same custom feed URL with different private source names must not share response snapshots');
  const anonymous=await getRssContext(await request());assert.ok(!keys.includes(homeNewsCacheKey(anonymous.sources,'zh-CN')));
  const now = Date.now();
  const previousHour = Math.floor(now / HOME_NEWS_REFRESH_MS) * HOME_NEWS_REFRESH_MS - 1;
  for(let index=0;index<contexts.length;index++){
   const context=contexts[index],source=context.sources.find(source=>source.id!=='dw-news')!;
   const snapshot:Snapshot={headlines:[{id:'fixture-'+index,title:`【虚构测试】${index}号图书馆试行延长开放时间`,sourceId:source.id,sourceName:source.name,url:`https://news.example/article-${index}`,publishedAt:new Date(now-3600000).toISOString(),summary:'仅供本地接口验证的虚构新闻摘要。',publisher:'news.example',feedRank:0}],index:[],indexAvailable:false,sourceErrors:[],fetchedAt:new Date().toISOString()};
   await prisma.newsSearchCache.create({data:{cacheKey:keys[index],status:'COMPLETED',leaseUntil:new Date(0),expiresAt:new Date(now+120000),resultJson:JSON.stringify(snapshot)}});
   const response=await home(await request(users[index])),data=await response.json();assert.equal(response.status,200,JSON.stringify(data));assert.equal(data.stories.length,1);assert.equal(data.stories[0].headline.sourceName,source.name);assert.ok(!JSON.stringify(data).includes(contexts[1-index].sources.find(item=>item.id!=='dw-news')!.name));
   assert.equal(data.sharedVersion, snapshot.fetchedAt);
   const conditional = new NextRequest(await request(users[index]));
   conditional.headers.set('If-None-Match', response.headers.get('etag')!);
   assert.equal((await home(conditional)).status, 304);
   const otherAccount = new NextRequest(await request(users[1 - index]));
   otherAccount.headers.set('If-None-Match', response.headers.get('etag')!);
   if (index === 1) assert.equal((await home(otherAccount)).status, 200);
   assert.equal(data.hotCount,0);assert.equal(data.stories[0].isHot,false);assert.ok(data.stories[0].imageHref.startsWith('/api/news/image?ticket='));
   assert.equal((await prisma.user.findUniqueOrThrow({where:{id:users[index]}})).creditBalanceCents,10000);
   assert.equal(await prisma.modelUsageEvent.count({where:{userId:users[index]}}),0);
  }
  const row=await prisma.newsSearchCache.findUniqueOrThrow({where:{cacheKey:keys[0]}}),snapshot=JSON.parse(row.resultJson!) as Snapshot;
  assert.equal((await readHomeSnapshot(keys[0]))?.stale,false);
  await prisma.newsSearchCache.update({
   where: { id: row.id },
   data: { resultJson: JSON.stringify({ ...snapshot, fetchedAt: new Date(previousHour).toISOString() }) },
  });
  assert.equal((await readHomeSnapshot(keys[0]))?.stale, true, 'snapshots from the previous hour remain readable and stale');
  await prisma.newsSearchCache.update({
   where: { id: row.id },
   data: { resultJson: JSON.stringify({ ...snapshot, fetchedAt: new Date(now - HOME_NEWS_RETENTION_MS - 1).toISOString() }) },
  });
  assert.equal(await readHomeSnapshot(keys[0]), null, 'stale fallback is bounded by retention');
  assert.equal((await refresh(new Request('http://localhost/api/news/home', {
    method: 'POST', headers: { Origin: 'https://other.example' },
  }))).status, 403);
  const custom = snapshot.headlines[0];
  const crowded = Array.from({ length: 90 }, (_, i) => ({
    ...custom, id: `dw-${i}`, sourceId: 'dw-news', title: `Fictional headline ${String(i).padStart(3, '0')}`,
    publisher: 'dw', url: `https://dw.example/${i}`, feedRank: i, publishedAt: new Date(now - i * 60_000).toISOString(),
  }));
  const fromCustom = Array.from({ length: 8 }, (_, i) => ({
    ...custom, title: `Fictional custom headline ${i}`, url: `https://news.example/custom/${i}`,
    feedRank: i, publishedAt: new Date(now - (100 + i) * 60_000).toISOString(),
  }));
  const payload = homeNewsPayload({ ...snapshot, headlines: [...crowded, ...fromCustom] }, contexts[0].sources, 'zh-CN');
  const publicCustomId = payload.sources.find(source => source.id !== 'dw-news')!.id;
  assert.equal(payload.stories.length, 80);
  assert.ok(payload.stories.every(story => story.headline.sourceId !== publicCustomId));
  assert.equal(payload.sourceHeadlines?.[publicCustomId].length, 8, 'per-source results survive the global ranking cap');
  assert.ok(payload.sourceHeadlines?.[publicCustomId].every(headline => headline.sourceId === publicCustomId));
  const historical = { ...custom, title: '人工智能与职业培训' + suffix,
    url: 'https://news.example/historical/' + suffix, publishedAt: new Date(now - 2 * 86400000).toISOString() };
  const recent = { ...custom, title: '教育领域研究' + suffix, summary: '人工智能与职业培训',
    url: 'https://news.example/recent/' + suffix, publishedAt: new Date(now - 60000).toISOString() };
  const expired = { ...historical, url: historical.url + '/old', publishedAt: new Date(now - 8 * 86400000).toISOString() };
  await archiveNews(contexts[0].sources, { ...snapshot, headlines: [historical, expired] });
  await archiveNews(contexts[0].sources, { ...snapshot, headlines: [recent, recent] });
  const matches = await searchArchive(contexts[0].sources, '人工智能', undefined, now);
  assert.deepEqual(matches.map(item => item.url), [historical.url, recent.url]);
  assert.deepEqual(await searchArchive(contexts[1].sources, '人工智能'), []);
  assert.deepEqual(await searchArchive(contexts[0].sources, '人工智能', undefined, now + 8 * 86400000), []);
  const historyRequest = await request(users[0]);
  const search = (source: string) => home(new NextRequest(historyRequest.url + '&source=' + source + '&keyword=' +
    encodeURIComponent('人工智能'), { headers: historyRequest.headers }));
  const localized = await (await search(publicCustomId)).json();
  assert.equal(localized.headlines.length, 2);
  assert.equal(localized.headlines[0].sourceId, publicCustomId);
  assert.ok(!JSON.stringify(localized).includes('feed.xml'));
  assert.deepEqual((await (await search('dw-news')).json()).headlines, []);
  assert.equal((await search('foreign-source')).status, 400);
  const discoverySource = RSS_SOURCE_CATALOG.find(source => source.id === 'dialogue-earth')!;
  const discovery = homeNewsPayload({
    ...snapshot, headlines: [{ ...custom, sourceId: discoverySource.id, sourceName: discoverySource.name, summary: undefined }],
  }, [discoverySource], 'zh-CN');
  assert.equal(discovery.stories[0].imageHref, undefined, 'discovery cards do not generate a ticket to fetch the article for images');
  assert.equal(discovery.sourceHeadlines?.[discoverySource.id][0].imageHref, undefined);
  const future={...snapshot,headlines:snapshot.headlines.map(item=>({...item,publishedAt:new Date(now+86400000).toISOString()}))};
  assert.equal(homeNewsPayload(future,contexts[0].sources,'zh-CN').stories[0].headline.publishedAt,'');
  assert.equal((await image(new Request('http://localhost/api/news/image?ticket=bad'))).status,400);
  // A slow worker must not overwrite a newer lease owner or discard a good
  // snapshot while other readers are waiting for the refresh.
  const leaseKey=homeNewsCacheKey(contexts[0].sources,`lease-${suffix}`);keys.push(leaseKey);
  await prisma.newsSearchCache.create({data:{cacheKey:leaseKey,status:'COMPLETED',leaseUntil:new Date(0),expiresAt:new Date(now+3600000),resultJson:JSON.stringify({...snapshot,fetchedAt:new Date(previousHour).toISOString()})}});
  let release!:()=>void,started!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve}),began=new Promise<void>(resolve=>{started=resolve});
  const first=refreshHomeSnapshot(leaseKey,contexts[0].sources,'zh-CN',async()=>{started();await gate;return snapshot});
  await began;
  try{
   await assert.rejects(refreshHomeSnapshot(leaseKey,contexts[0].sources,'zh-CN',async()=>snapshot),FeedRefreshingError);
   assert.equal((await readHomeSnapshot(leaseKey))?.stale,true);
   await prisma.newsSearchCache.update({where:{cacheKey:leaseKey},data:{leaseUntil:new Date(0)}});
   const newer={...snapshot,headlines:snapshot.headlines.map(item=>({...item,title:'【虚构测试】新租约同步结果'}))};
   await refreshHomeSnapshot(leaseKey,contexts[0].sources,'zh-CN',async()=>newer);
  }finally{release();await first}
  const saved=await prisma.newsSearchCache.findUniqueOrThrow({where:{cacheKey:leaseKey}});
  assert.equal(JSON.parse(saved.resultJson!).headlines[0].title,'【虚构测试】新租约同步结果');
  assert.ok(saved.expiresAt.getTime() > Date.now() + HOME_NEWS_RETENTION_MS - 60_000, 'cleanup retains successful snapshots between retries');
  await refreshHomeSnapshot(leaseKey, contexts[0].sources, 'zh-CN', async () => {
   throw new Error('the current hour must reuse the published snapshot');
  });
  await prisma.newsSearchCache.update({
   where: { cacheKey: leaseKey },
   data: { resultJson: JSON.stringify({ ...snapshot, fetchedAt: new Date(previousHour).toISOString() }) },
  });
  await assert.rejects(refreshHomeSnapshot(leaseKey, contexts[0].sources, 'zh-CN', async () => {
   throw new Error('fixture provider failed');
  }), /fixture provider failed/);
  assert.equal((await readHomeSnapshot(leaseKey))?.data.fetchedAt, new Date(previousHour).toISOString());
  await assert.rejects(refreshHomeSnapshot(leaseKey, contexts[0].sources, 'zh-CN', async () => snapshot), FeedRefreshingError);
  assert.equal(await prisma.audit.count({where:{userId:{in:users}}}),0);assert.equal(await prisma.pointTransaction.count({where:{userId:{in:users}}}),0);
  const previous = await prisma.newsPushProviderSetting.findMany({where: {provider: {in: ['muse', 'dot']}}});
  const admin = await prisma.user.create({data: {email: 'push-admin-' + suffix + '@example.test', password: '!passwordless', role: 'super_admin'}});
  users.push(admin.id);
  const settingsRequest = async (id: string, provider: string, token: string | null) => new NextRequest('http://localhost/api/admin/news-push', {
    method: 'PATCH',
    headers: {origin: 'http://localhost', 'content-type': 'application/json',
     cookie: 'next-auth.session-token=' + await encode({secret: process.env.NEXTAUTH_SECRET!, token: {id, sessionVersion: 1}})},
    body: JSON.stringify({provider, token}),
  });
  try {
   const token = crypto.randomBytes(32).toString('hex');
   const rotated = crypto.randomBytes(32).toString('hex');
   const dotToken = crypto.randomBytes(32).toString('hex');
   assert.equal((await configurePush(await settingsRequest(users[0], 'muse', token))).status, 403);
   const status = await configurePush(await settingsRequest(admin.id, 'muse', token));
   assert.equal(status.status, 200);
   assert.deepEqual(await status.json(), {provider: 'muse', enabled: true});
   const dotStatus = await configurePush(await settingsRequest(admin.id, 'dot', dotToken));
   assert.equal(dotStatus.status, 200);
   assert.equal(await authenticateNewsPush('muse', 'Bearer ' + token), 'muse');
   assert.equal(await authenticateNewsPush('dot', 'Bearer ' + dotToken), 'dot');
   await assert.rejects(authenticateNewsPush('dot', 'Bearer ' + token), {status: 401});
   const record = await prisma.newsPushProviderSetting.findUniqueOrThrow({where: {provider: 'muse'}});
   assert.notEqual(record.tokenHash, token);

   const event = {
    eventId: suffix, publisher: 'Fixture Publisher', title: 'Fixture pushed article ' + suffix,
    url: 'https://example.com/push/' + suffix + '?utm_source=muse',
    language: 'en-US', publishedAt: new Date().toISOString(),
   };
   const ctx = {params: Promise.resolve({provider: 'muse'})};
   const submit = (body: object) => ingestPush(new NextRequest('http://localhost/api/news/ingest/muse', {
    method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: JSON.stringify(body),
   }), ctx);
   keys.push(...[suffix, suffix + '-other'].map(id => 'news-push:muse:' + crypto.createHash('sha256').update(id).digest('hex')));
   assert.equal((await submit(event)).status, 201);
   const duplicate = await submit(event);
   assert.equal(duplicate.status, 200);
   assert.equal((await duplicate.json()).duplicate, true);
   assert.equal((await submit({...event, eventId: suffix + '-other', url: 'https://example.org/news/' + suffix})).status, 201);
   await assert.rejects(storeNewsPush('muse', {...event, url: 'https://127.0.0.1/news'}), {status: 400});
   await assert.rejects(storeNewsPush('muse', {...event, url: 'http://example.com/news'}), {status: 400});
   const before = await loadPublicNewsPush();
   const content = ('The city library extended its evening hours after collecting feedback from readers who work during the day. '
     + 'The trial will run for six weeks before the library board compares evening attendance across the branches. ').repeat(45).trim();
   const imageBase64 = (await sharp({create: {
    width: 100, height: 70, channels: 3, background: '#658cbf',
   }}).png().toBuffer()).toString('base64');
   assert.equal((await submit({...event, imageBase64: 'aW52YWxpZA=='})).status, 400);
   assert.equal((await submit({...event, url: 'https://example.com/another-article'})).status, 409);
   const enrichment = await submit({...event, content, imageBase64});
   assert.equal(enrichment.status, 200);
   assert.deepEqual(await enrichment.json(), {
    accepted: false, duplicate: false, updated: true, contentAccepted: true, imageAccepted: true,
   });
   assert.equal((await (await submit({...event, content, imageBase64})).json()).duplicate, true);
   const pushed = await loadPublicNewsPush();
   assert.notEqual(pushed.revision, before.revision);
   assert.deepEqual(pushed.headlines.map(item => item.receivedAt), before.headlines.map(item => item.receivedAt));
   assert.ok(!JSON.stringify(pushed).includes(content));
   assert.ok(pushed.revision);
   assert.ok(pushed.headlines.some(item => item.url === 'https://example.org/news/' + suffix));
   const headline = pushed.headlines.find(item => item.url === 'https://example.com/push/' + suffix)!;
   assert.ok(headline);
   assert.ok((await loadPublicNewsPush('en-US')).headlines.some(item => item.title === event.title));
   assert.equal(mergePublicNewsPush({...snapshot, headlines: [headline]}, pushed).headlines.filter(item => item.url === headline.url).length, 1);

   const trustedRequest = await request(users[0], 'zh-CN');
   assert.ok(headline.pushRef);
   assert.ok(headline.imageHref);
   const imagePath = 'http://localhost' + headline.imageHref;
   const imageContext = {params: Promise.resolve({ref: headline.pushRef})};
   const photo = await pushedImage(new Request(imagePath), imageContext);
   assert.equal(photo.status, 200);
   assert.equal(photo.headers.get('content-type'), 'image/jpeg');
   assert.equal((await sharp(Buffer.from(await photo.arrayBuffer())).metadata()).format, 'jpeg');
   const parse = (url: string, cookie?: string) => parseArticle(new NextRequest('http://localhost/api/parse-url', {
    method: 'POST',
    headers: {origin: 'http://localhost', 'content-type': 'application/json',
     'x-forwarded-for': '198.51.100.' + (1 + Number.parseInt(suffix.slice(0, 2), 16) % 200), ...(cookie ? {cookie} : {})},
    body: JSON.stringify({url, pushRef: headline.pushRef}),
   }));
   assert.equal((await parse(event.url)).status, 401);
   const cookie = trustedRequest.headers.get('cookie')!;
   assert.equal((await parse('https://example.com/wrong-article', cookie)).status, 404);
   const parsed = await parse(event.url, cookie);
   assert.equal(parsed.status, 200);
   assert.equal(parsed.headers.get('cache-control'), 'private, no-store');
   assert.deepEqual(await parsed.json(), {
    title: event.title, source: event.publisher, content, publishedAt: event.publishedAt, url: headline.url, pushRef: headline.pushRef,
   });
   const auditMaterial = await readNewsPushForAudit(headline.pushRef, headline.url, content);
   assert.equal(auditMaterial?.suppliedContent, true);
   assert.ok(auditMaterial.jpeg?.length);
   assert.equal(await readNewsPushForAudit(headline.pushRef, 'https://example.com/wrong-article', content), null);
   const dotId = suffix + '-dot';
   keys.push('news-push:dot:' + crypto.createHash('sha256').update(dotId).digest('hex'));
   const direct = await ingestPush(new NextRequest('http://localhost/api/news/ingest/dot', {
    method: 'POST', headers: {authorization: 'Bearer ' + dotToken, 'content-type': 'application/json'},
    body: JSON.stringify({...event, eventId: dotId, title: 'Dot library fixture ' + suffix, url: 'https://example.org/dot/' + suffix, content, imageBase64}),
   }), {params: Promise.resolve({provider: 'dot'})});
   assert.equal(direct.status, 201);
   assert.deepEqual(await direct.json(), {
    accepted: true, duplicate: false, contentAccepted: true, imageAccepted: true,
   });
   const normalDuplicate = {...snapshot.headlines[0], url: headline.url};
   const testSnapshot = {...snapshot, headlines: [normalDuplicate], fetchedAt: new Date().toISOString()};
   await prisma.newsSearchCache.update({where: {cacheKey: keys[0]}, data: {resultJson: JSON.stringify(testSnapshot)}});
   const assertPinned = (data: HomeNewsResponse) => {
    assert.ok(data.sources.some(source => source.id === AGENT_PUSH_SOURCE_ID && source.nameZh === '智能体推送'));
    assert.ok(data.stories.length >= 2 && data.stories.slice(0, 2).every(story => story.isHot && story.headline.sourceId === AGENT_PUSH_SOURCE_ID));
    assert.equal(data.stories.filter(story => story.headline.url === headline.url).length, 1);
    assert.ok(data.sourceHeadlines?.[AGENT_PUSH_SOURCE_ID].some(item => item.url === headline.url && item.imageHref === headline.imageHref));
    assert.ok(!JSON.stringify(data).includes(content));
   };
   const response = await home(trustedRequest);
   assert.equal(response.status, 200);
   assertPinned(await response.json());
   const searched = await home(new NextRequest(trustedRequest.url + '&source=' + AGENT_PUSH_SOURCE_ID + '&keyword=' + encodeURIComponent(suffix), {headers: trustedRequest.headers}));
   assert.equal(searched.status, 200);
   assert.ok((await searched.json()).headlines.some((item: {url: string}) => item.url === headline.url));
   const dw = RSS_SOURCE_CATALOG.find(source => source.id === 'dw-news')!;
   const oldFeedUrl = dw.feedUrlZh;
   try {
    dw.feedUrlZh = 'https://127.0.0.1/not-a-feed';
    const headers = new Headers(trustedRequest.headers);
    headers.set('origin', 'http://localhost');
    headers.set('x-forwarded-for', '192.0.2.' + (1 + Number.parseInt(suffix.slice(0, 2), 16) % 200));
    const refreshed = await refresh(new NextRequest(trustedRequest.url, {method: 'POST', headers}));
    assert.equal(refreshed.status, 200);
    const refreshedData = await refreshed.json();
    assert.equal(refreshedData.stale, true);
    assertPinned(refreshedData);
   } finally {
    dw.feedUrlZh = oldFeedUrl;
   }

   assert.equal((await configurePush(await settingsRequest(admin.id, 'muse', rotated))).status, 200);
   await assert.rejects(authenticateNewsPush('muse', 'Bearer ' + token), {status: 401});
   assert.equal(await authenticateNewsPush('muse', 'Bearer ' + rotated), 'muse');
   assert.equal((await configurePush(await settingsRequest(admin.id, 'muse', null))).status, 200);
   await assert.rejects(authenticateNewsPush('muse', 'Bearer ' + rotated), {status: 404});
   assert.equal(await authenticateNewsPush('dot', 'Bearer ' + dotToken), 'dot');
   const remainingPushes = await loadPublicNewsPush();
   assert.ok(!remainingPushes.headlines.some(item => item.url === headline.url));
   assert.ok(remainingPushes.headlines.some(item => item.url === 'https://example.org/dot/' + suffix));
   assert.equal((await pushedImage(new Request(imagePath), imageContext)).status, 404);
   assert.equal((await parse(event.url, cookie)).status, 404);
  } finally {
   await prisma.$transaction([
    prisma.newsPushProviderSetting.deleteMany({where: {provider: {in: ['muse', 'dot']}}}),
    ...(previous.length ? [prisma.newsPushProviderSetting.createMany({data: previous})] : []),
   ]);
  }
  console.log('Home news smoke passed: personal-source isolation, anonymous scope, locale-safe catalog, conditional reads, hourly freshness and stale-on-error retention, concurrent refresh and superseded lease protection, future dates, signed image boundary and no model/report/credit side effects.');
 }finally{await prisma.newsHeadlineHistory.deleteMany({where:{headline:{contains:suffix}}});await prisma.newsSearchCache.deleteMany({where:{cacheKey:{in:keys}}});await prisma.user.deleteMany({where:{id:{in:users}}});await prisma.$disconnect()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
