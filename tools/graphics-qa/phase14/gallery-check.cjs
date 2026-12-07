const path = require('node:path');
const { chromium } = require('playwright-core');
const { write } = require('../capture.cjs');

async function check() {
  const browser=await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  try {
    const errors=[], page=await browser.newPage();
    page.on('pageerror', e=>errors.push(e.message));
    await page.goto(process.argv[2]);
    const ids=await page.locator('#camera option').evaluateAll(o=>o.map(e=>e.value));
    const photos=new Set();
    await page.locator('#layout').selectOption('stills');
    for(const id of ids) {
      await page.locator('#camera').selectOption(id);
      const images=await page.locator('#stills img').evaluateAll(async all=>Promise.all(all.map(async m=>{
        await m.decode();
        return {url:m.src,w:m.naturalWidth,h:m.naturalHeight};
      })));
      if(images.length!==2||images.some(m=>m.w!==1366||m.h!==768))throw Error('Invalid images at '+id);
      for(const m of images) photos.add(m.url);
    }
    await page.locator('#layout').selectOption('split');
    await page.locator('#boundary').press('End');
    await page.locator('#boundary').press('ArrowLeft');
    const split=await page.locator('#matched').evaluate(e=>e.style.getPropertyValue('--split'));
    const clips=await page.locator('video').evaluateAll(async videos=>Promise.all(videos.map(async v=>{
      const [movie,poster]=await Promise.all([v.src,v.poster].map(src=>fetch(src,{method:'HEAD'})));
      return {url:v.src,movie:movie.status,poster:poster.status};
    })));
    if(errors.length||split!=='99%'||ids.length*2!==photos.size||clips.length<6||clips.some(c=>c.movie!==200||c.poster!==200))
      throw Error(JSON.stringify({errors,split,clips}));
    const file=path.resolve(__dirname,'../../../docs/graphics/phase14/gallery-check.json');
    write(file,{cameras:ids.length,decodedImages:photos.size,split,clips,errors});
    console.log(ids.length+' camera pairs and '+clips.length+' clips passed');
  } finally { await browser.close(); }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
