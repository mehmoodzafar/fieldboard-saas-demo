import { expect, test, type Page } from '@playwright/test'

const problems = new WeakMap<Page, string[]>()

test.beforeEach(({ page }) => {
  const list: string[] = []
  problems.set(page, list)
  page.on('pageerror', (e) => list.push(e.message))
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('status of 4') && list.push(m.text()))
})
test.afterEach(({ page }) => {
  expect(problems.get(page)).toEqual([])
})

async function openAs(page: Page, button: RegExp) {
  await page.goto('/')
  await page.getByRole('button', { name: button }).click()
  await page.waitForURL('**/board')
}
const lane = (page: Page, name: string) => page.locator(`.lane[data-tech="${name}"]`)
const card = (page: Page, number: number) => page.locator(`[data-job="${number}"]`)

test('drag a waiting job to a person, get refused on a busy slot, and take it off again', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  await page.getByRole('button', { name: 'Day after' }).click()
  await page.getByRole('button', { name: 'Day after' }).click()
  await expect(page.locator('.lane .card')).toHaveCount(0)

  const drag = async (number: number, to: { person: string; y: number }) => {
    const from = await card(page, number).boundingBox()
    const target = await lane(page, to.person).boundingBox()
    if (!from || !target) throw new Error('nothing to drag')
    await page.mouse.move(from.x + 40, from.y + 14)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, from.y + 40, { steps: 3 })
    await page.mouse.move(target.x + 60, target.y + to.y, { steps: 6 })
    await page.mouse.up()
  }
  await drag(1014, { person: 'Marcus Bell', y: 130 })
  await expect(lane(page, 'Marcus Bell').locator('[data-job="1014"]')).toBeVisible()
  await expect(page.getByRole('status').first()).toContainText('Job 1014 is booked: Marcus Bell')

  await drag(1015, { person: 'Marcus Bell', y: 160 })
  await expect(page.locator('.toast')).toContainText('Marcus Bell is already on job 1014, Humidifier install')
  await expect(page.locator('.tray [data-job="1015"]')).toBeVisible()
  await expect(page.locator('dialog')).toHaveCount(0) // a drag never opens the job

  const from = await card(page, 1014).boundingBox()
  const tray = await page.locator('.tray').boundingBox()
  if (!from || !tray) throw new Error('nothing to drag')
  await page.mouse.move(from.x + 20, from.y + 10)
  await page.mouse.down()
  await page.mouse.move(tray.x + 60, tray.y + 500, { steps: 8 })
  await page.mouse.up()
  await expect(page.locator('.tray [data-job="1014"]')).toBeVisible()
})

test('nothing can be booked while the next day is still loading', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  let slow = true
  await page.route('**/api/op/board.get', async (route) => {
    if (slow) await new Promise((r) => setTimeout(r, 1500))
    await route.continue()
  })
  const sent: string[] = []
  page.on('request', (r) => r.url().includes('job.book') && sent.push(r.url()))
  await page.getByRole('button', { name: 'Day after' }).click()
  await expect(page.locator('.board-page')).toHaveAttribute('aria-busy', 'true')
  await card(page, 1016).focus()
  await page.keyboard.press('Space')
  await expect(page.locator('.preview')).toHaveCount(0)
  slow = false
  await expect(page.locator('.board-page')).toHaveAttribute('aria-busy', 'false')
  await page.keyboard.press('Space')
  await expect(page.locator('.preview')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(sent).toEqual([])
})

test('book the same way with only the keyboard', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Day after' }).click()
  await expect(page.locator('.board-page')).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.lane .card')).toHaveCount(0)
  await card(page, 1016).focus()
  await page.keyboard.press('Space')
  await expect(page.locator('.preview')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.preview')).toHaveCount(0)

  await page.keyboard.press('Space')
  const said = page.locator('p[aria-live=assertive]')
  await page.keyboard.press('ArrowRight')
  await expect(said).toContainText('Marcus Bell')
  const before = await said.textContent()
  await page.keyboard.press('ArrowDown')
  await expect(said).not.toHaveText(before ?? '')
  await expect(said).toContainText('Free.')
  await page.keyboard.press('Enter')
  await expect(lane(page, 'Marcus Bell').locator('[data-job="1016"]')).toBeVisible()
})

test('job, slot and ticket live in one sheet, and the technician sees the reply', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  await page.getByRole('link', { name: 'Tickets' }).click()
  await page.getByRole('button', { name: /Customer asks about the warranty/ }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('heading', { name: 'Furnace will not light' })).toBeVisible()
  await expect(sheet).toContainText('Dana Whitlock,')
  await sheet.getByLabel('Reply to Customer asks about the warranty').fill('Photo received, thank you.')
  await sheet.getByRole('button', { name: 'Reply' }).click()
  await expect(sheet.getByText('Photo received, thank you.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  await page.getByRole('button', { name: 'Technician' }).click()
  await expect(page.getByRole('link', { name: 'My day' })).toBeVisible()
  await page.getByRole('link', { name: 'Tickets' }).click()
  await expect(page.getByText('Photo received, thank you.')).toBeVisible()
  await expect(page.locator('.list li')).toHaveCount(1)
})

test('the clock-change day has no 2 AM', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  await page.getByRole('button', { name: 'Next clock change' }).click()
  await expect(page.locator('.clock-note')).toContainText(/2[35] hours/)
  const hours = await page.locator('.hours span').allTextContents()
  expect([23, 25]).toContain(hours.length)
})

test('owner pays the pretend checkout and invites someone who then joins', async ({ page, browser }) => {
  await openAs(page, /As owner/)
  await page.getByRole('link', { name: 'Billing' }).click()
  await expect(page.getByText('No real Stripe account is connected.')).toBeVisible()
  await page.getByRole('button', { name: 'Payment details, or cancel' }).click()
  await page.getByRole('button', { name: 'Cancel the subscription now' }).click()
  await expect(page.getByRole('heading', { name: 'You are on Starter' })).toBeVisible()

  await page.getByRole('link', { name: 'Crew' }).click()
  await page.getByLabel('Email').fill('robin@northside.example')
  await page.getByRole('button', { name: 'Make an invite link' }).click()
  await expect(page.locator('.toast')).toContainText('The Starter plan allows 3 people')

  await page.getByRole('link', { name: 'Billing' }).click()
  await page.getByRole('button', { name: 'Choose Crew' }).click()
  await page.getByRole('button', { name: 'Pay with pretend money' }).click()
  await expect(page.getByRole('heading', { name: 'You are on Crew' })).toBeVisible()
  await expect(page.getByText('Checkout finished')).toBeVisible()

  await page.getByRole('link', { name: 'Crew' }).click()
  await page.getByLabel('Email').fill('robin@northside.example')
  await page.getByRole('button', { name: 'Make an invite link' }).click()
  const link = (await page.locator('.notes code').textContent()) ?? ''
  const other = await (await browser.newContext()).newPage()
  await other.goto(link)
  await other.getByLabel('Your name').fill('Robin Vale')
  await other.getByLabel(/Password/).fill('a long password')
  await other.getByRole('button', { name: 'Join' }).click()
  await other.waitForURL('**/board')
  await expect(other.getByText('Nothing booked for you on this day.')).toBeVisible()
  await other.goto(link)
  await expect(other.getByRole('heading', { name: 'This invite does not work' })).toBeVisible()
})

test('every attack on the break-it page holds', async ({ page }) => {
  await openAs(page, /as dispatcher/)
  await page.getByRole('link', { name: 'Break it' }).click()
  const rows = page.locator('.check-row')
  await expect(rows).toHaveCount(5)
  for (let i = 0; i < 5; i++) {
    await rows.nth(i).getByRole('button').click()
    await expect(rows.nth(i).locator('.verdict')).toHaveText('It held.')
  }
})

test('fits a 375 px phone and books from the form there', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true })
  const page = await context.newPage()
  await openAs(page, /as dispatcher/)
  for (const path of ['/board', '/jobs', '/tickets', '/crew', '/proof']) {
    await page.goto(path)
    await expect(page.locator('h1')).toBeVisible()
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(wide, path).toBeLessThanOrEqual(0)
  }
  await page.goto('/board')
  await page.locator('.tray [data-job="1013"]').tap()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Person').selectOption({ label: 'Ruth Ferreira' })
  await sheet.getByLabel('Date').fill('2027-02-10')
  await sheet.getByRole('combobox', { name: 'Start' }).selectOption({ label: '3:15 PM' })
  await sheet.getByRole('button', { name: 'Book the job' }).click()
  await expect(sheet.getByText('Ruth Ferreira, Feb 10, 3:15 PM to 4:45 PM')).toBeVisible()
  await context.close()
})
