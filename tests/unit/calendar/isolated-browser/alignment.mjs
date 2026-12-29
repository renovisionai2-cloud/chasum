import { expect } from '@playwright/test';
import { resolve } from 'node:path';

export async function runAlignment({browser, origin, output}) {
  const results = [];
  for (const [width, height, timezoneId] of [[1440,900,'America/Toronto'], [834,1112,'America/Los_Angeles'], [390,844,'Asia/Kolkata']]) {
    const context = await browser.newContext({viewport:{width,height}, timezoneId, hasTouch:width < 1024});
    const errors = [], writes = [];
    await context.exposeFunction('__recordWriteAttempt', name => writes.push(name));
    await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-29T13:00:00Z'));
    const url = origin + '/tests/unit/calendar/isolated-browser/index.html?fixture=alignment&date=2026-12-29&view=';
    await page.goto(url + 'day');
    if (width < 768) {
      await expect(page.getByRole('button',{name:/5:40 PM.*Visit 0/})).toBeVisible();
      await page.getByRole('button',{name:/Add appointment on December 29/}).click();
      await expect(page.locator('[name="date"]')).toHaveValue('2026-12-29');
      results.push({width, timezoneId, agenda:true});
    } else {
      const col = page.locator('[data-staff-column="staff"]');
      const grid = page.locator('[aria-label^="Day view for"]');
      for (const [staff, offset, minute] of [['staff',1,0], ['staff',29,0], ['staff1',31,15], ['staff',61,30]]) {
        if (offset !== 1) await page.reload();
        await col.waitFor();
        await page.evaluate(async()=>{await document.fonts.ready});
        await grid.evaluate(e=>{e.style.scrollBehavior='auto';e.scrollTop=1150;e.scrollIntoView({block:'center'})});
        const geometry = await col.evaluate(c=>{
          const rect = e => e.getBoundingClientRect();
          const labels = c.parentElement.previousElementSibling.children;
          const rows = c.querySelectorAll('button:not([title])');
          const axis = rect(labels[11]);
          return {axis:axis.top, row:axis.height, slot:rect(rows[10]).top-axis.top,
            pitch:rect(rows[11]).top-rect(rows[10]).top,
            cards:[...c.querySelectorAll('button[title]')].map(e=>[e.title,rect(e).top-axis.top,rect(e).height])};
        });
        expect(geometry.pitch).toBe(geometry.row);
        expect(geometry.slot).toBe(0);
        expect(geometry.cards).toHaveLength(3);
        for (const [i,[start,duration,label]] of [[40,30,'5:40 PM'],[75,10,'6:15 PM'],[90,30,'6:30 PM']].entries()) {
          const [title,y,h] = geometry.cards[i];
          expect(title).toContain(label);
          expect(Math.abs(y-start*geometry.row/60)).toBeLessThan(0.1);
          expect(Math.abs(h-duration*geometry.row/60)).toBeLessThan(0.1);
        }
        if (offset === 1) await page.screenshot({path:resolve(output,'day-'+width+'.png')});
        const slot = page.locator('[data-staff-column="'+staff+'"] button:not([title])').nth(10);
        const box = await slot.boundingBox();
        if (width < 1024) await page.touchscreen.tap(box.x+12,box.y+offset);
        else await page.mouse.click(box.x+12,box.y+offset);
        const expected = '2026-12-29T22:'+String(minute).padStart(2,'0')+':00.000Z';
        await expect(page.locator('[name="start_time"]')).toHaveValue(expected);
        await expect(page.locator('[name="staff_id"]')).toHaveValue(staff);
        await expect(page.locator('#bs-location')).toHaveValue('loc2');
        results.push({width,timezoneId,staff,offset,expected,geometry});
        if (staff === 'staff' && (offset === 1 || minute === 30)) {
          await page.evaluate(()=>{
            window.__fixtureActions.previewBookingSheetAvailability = () => ({
              slots:[{start:'2026-12-29T22:00:00.000Z',end:'2026-12-29T22:30:00.000Z'}],
              alternativeStaff:[], alternativeDays:[]
            });
          });
          const search = page.getByRole('combobox',{name:'Search customers'});
          await search.fill('Test Customer');
          await expect(page.getByRole('option',{name:/Test Customer/})).toBeVisible();
          await search.press('Enter');
          await page.locator('#bs-service').selectOption('svc2');
          const submit = page.getByRole('button',{name:'Confirm appointment',exact:true});
          if (minute === 30) {
            await expect(page.getByText(/This start is unavailable/)).toBeVisible();
            await expect(submit).toBeDisabled();
          } else await expect(submit).toBeEnabled();
        }
      }
      await page.goto(url+'week');
      const card = page.locator('button[title^="Visit 0"]').first();
      await card.waitFor({timeout:5000});
      const delta = await card.evaluate(e=>{
        const axis = e.parentElement.parentElement.parentElement.children[10];
        return e.getBoundingClientRect().top-axis.getBoundingClientRect().top-axis.getBoundingClientRect().height*2/3;
      });
      expect(Math.abs(delta)).toBeLessThan(0.1);
      results.push({width,weekError:delta});
    }
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
    await context.close();
  }
  return results;
}
