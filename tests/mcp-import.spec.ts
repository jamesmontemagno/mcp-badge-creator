import { expect, test } from '@playwright/test'

const config = {
  servers: {
    weather: {
      command: 'npx',
      args: ['-y', 'weather-server', '--units', 'metric'],
      env: { TOKEN: '${input:token}' },
      custom: { enabled: true }
    },
    calendar: {
      command: 'node',
      args: ['calendar.js', '--timezone', 'UTC'],
      env: { TOKEN: '${input:token}' }
    }
  },
  inputs: [{ id: 'token', type: 'promptString', description: 'API token', password: true, value: 'sample-private-value' }]
}

test('selects imported servers and generates distinct safe links and README', async ({ page }) => {
  await page.goto('/mcp')
  await page.getByLabel('Server Name *').fill('existing-edit')
  await page.getByRole('button', { name: 'Paste JSON' }).click()
  await page.locator('textarea').fill(JSON.stringify(config))
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Select MCP servers' })
  await expect(dialog.getByRole('button', { name: 'Import selected' })).toBeDisabled()
  await dialog.getByLabel('weather').check()
  await dialog.getByLabel('calendar').check()
  await dialog.getByRole('button', { name: 'Import selected' }).click()

  for (const [name, server] of Object.entries(config.servers)) {
    const href = await page.getByRole('link', { name: `Install ${name}` }).first().getAttribute('href')
    const url = new URL(href!)
    const generated = JSON.parse(url.searchParams.get('config')!)
    expect(url.searchParams.get('name')).toBe(name)
    expect(generated.args).toEqual(server.args)
    expect(generated.inputs[0].id).toBe('token')
    expect(JSON.stringify(generated)).not.toContain('sample-private-value')
  }

  await page.getByRole('button', { name: 'Getting Started README' }).click()
  const readme = page.locator('.readme-preview code')
  await expect(readme).toContainText('weather-server')
  await expect(readme).toContainText('calendar.js')
  await expect(readme).toContainText('"custom"')
  await expect(readme).not.toContainText('sample-private-value')

  await page.getByRole('button', { name: 'Select imported servers' }).click()
  await dialog.getByLabel('weather').uncheck()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(readme).toContainText('weather-server')
  await page.getByRole('button', { name: 'Select imported servers' }).click()
  await dialog.getByLabel('weather').uncheck()
  await dialog.getByRole('button', { name: 'Import selected' }).click()
  await expect(readme).not.toContainText('weather-server')
  await expect(readme).toContainText('calendar.js')
  await page.getByRole('button', { name: 'Return to form' }).click()
  await expect(page.getByLabel('Server Name *')).toHaveValue('existing-edit')
})

test('rejects malformed or empty imports without losing edits and imports a single server', async ({ page }) => {
  await page.goto('/mcp')
  await page.getByLabel('Server Name *').fill('existing-edit')
  await page.getByRole('button', { name: 'Paste JSON' }).click()
  for (const input of ['not json', '{"mcpServers":{}}']) {
    await page.locator('textarea').fill(input)
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByLabel('Server Name *')).toHaveValue('existing-edit')
  }
  await page.locator('textarea').fill(JSON.stringify({ mcpServers: { single: { command: 'npx', args: ['-y', 'single-server', '--mode', 'safe'] } } }))
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(page.getByLabel('Server Name *')).toHaveValue('single')
  const markdown = await page.locator('.markdown-output code').textContent()
  const href = markdown?.match(/\]\((https:\/\/vscode\.dev\/redirect\/mcp\/install\?[^)]+)\)/)?.[1]
  expect(JSON.parse(new URL(href!).searchParams.get('config')!).args).toEqual(['-y', 'single-server', '--mode', 'safe'])
})
