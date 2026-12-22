/**
 * Takes the screenshots in shots/ from the static demo build. The browser clock is set to
 * 11:15 AM in New York so the board shows a working day. Run `npm run demo:build` first.
 * If the server is also running (`npm start`), it adds the front page of the server version.
 */
import { chromium } from '@playwright/test'
import { openStaticDemo } from '../tests/e2e/static.ts'

const SERVER = 'http://127.0.0.1:4103/'
const serverIsUp = await fetch(SERVER).then((r) => r.ok, () => false)

const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
await Promise.all(
  [
    { name: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    { name: 'phone', viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 },
  ].map(async ({ name, ...options }) => {
    const page = await (await browser.newContext(options)).newPage()
    await page.clock.setFixedTime(new Date('2027-01-20T16:15:00Z'))
    const shot = async (label: string, fullPage = false) => {
      await page.waitForTimeout(400)
      await page.screenshot({ path: `shots/${name}-${label}.png`, fullPage })
    }
    const open = (tab: string) => page.getByRole('link', { name: tab }).click()
    const as = async (role: string) => {
      await page.getByRole('button', { name: role }).click()
      await page.locator(`.roles [aria-pressed=true]`, { hasText: role }).waitFor()
    }
    await openStaticDemo(page)
    await page.locator('.lane .card').first().waitFor()
    await shot('board')

    if (name === 'desktop') {
      const from = await page.locator('[data-job="1013"]').boundingBox()
      const to = await page.locator('.lane[data-tech="Ruth Ferreira"]').boundingBox()
      if (from && to) {
        await page.mouse.move(from.x + 40, from.y + 14)
        await page.mouse.down()
        await page.mouse.move(to.x + 70, to.y + 450, { steps: 8 })
        await shot('board-dragging')
        await page.mouse.move(from.x + 400, from.y - 200, { steps: 3 })
        await page.mouse.up()
      }
    } else {
      await page.getByRole('button', { name: 'Owen', exact: true }).click()
    }
    await page.locator('.lane [data-job="1007"]').click()
    await page.locator('dialog h2').waitFor()
    await shot('job')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Next clock change' }).click()
    await page.locator('.clock-note').waitFor()
    await shot('clock-change')
    await open('Break it')
    await page.locator('.check-row').nth(4).waitFor()
    for (const row of await page.locator('.check-row').all()) {
      await row.getByRole('button').click()
      await row.locator('.verdict').waitFor()
    }
    await shot('break-it', true)
    await as('Owner')
    await open('Billing')
    await page.locator('.statement').waitFor()
    await shot('billing')
    await open('Crew')
    await shot('crew', true)
    await as('Technician')
    await shot('my-day')

    if (serverIsUp) {
      const front = await (await browser.newContext(options)).newPage()
      await front.goto(SERVER)
      await front.waitForTimeout(400)
      await front.screenshot({ path: `shots/${name}-front.png` })
    }
  }),
)
await browser.close()
