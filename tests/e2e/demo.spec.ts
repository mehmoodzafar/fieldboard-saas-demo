import { expect, test } from '@playwright/test'
import { openStaticDemo } from './static.ts'

test('the static build runs Postgres in the browser, from a sub-folder, with no outside request', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const outside = await openStaticDemo(page)
  await expect(page.locator('.lane .card')).toHaveCount(12, { timeout: 25_000 })

  await page.getByRole('link', { name: 'Break it' }).click()
  const rows = page.locator('.check-row')
  await expect(rows).toHaveCount(5)
  for (let i = 0; i < 5; i++) {
    await rows.nth(i).getByRole('button').click()
    await expect(rows.nth(i).locator('.verdict')).toHaveText('It held.')
  }
  await page.getByLabel('SQL').fill('select distinct tenant_id from jobs')
  await page.getByRole('button', { name: 'Run the SQL' }).click()
  await expect(page.locator('.sql pre')).toHaveText(/^\{"tenant_id":"[\w-]+"\}$/)
  await page.getByLabel('SQL').fill('select * from sessions')
  await page.getByRole('button', { name: 'Run the SQL' }).click()
  await expect(page.locator('.sql pre')).toContainText('permission denied for table sessions')

  await page.getByRole('button', { name: 'Owner' }).click()
  await page.getByRole('link', { name: 'Billing' }).click()
  await page.getByRole('button', { name: 'Switch to Fleet' }).click()
  await expect(page.getByRole('heading', { name: 'You are on Fleet' })).toBeVisible()
  await page.getByRole('button', { name: 'Payment details, or cancel' }).click()
  await page.getByRole('button', { name: 'Make the next payment fail' }).click()
  await expect(page.getByText('The last payment failed.')).toBeVisible()

  await page.getByRole('button', { name: 'Technician' }).click()
  await expect(page.locator('.day li')).toHaveCount(3)
  await expect(page.getByText('What is real on this page')).toBeVisible()
  expect(outside).toEqual([])
  expect(errors).toEqual([])
})
