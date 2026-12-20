import { describe, expect, it } from 'vitest'
import {
  parseMCPConfigImport,
  selectMCPConfigImportServer
} from './mcpConfigImport'

describe('MCP config import parsing and selection', () => {
  it('parses multiple MCP servers and preserves each server args', () => {
    const parsed = parseMCPConfigImport(JSON.stringify({
      mcpServers: {
        first: { command: 'node', args: ['server.js', '--mode', 'first'] },
        second: { command: 'python', args: ['server.py', '--port', '9000'] }
      }
    }))

    expect(parsed?.servers).toEqual([
      { name: 'first', config: { command: 'node', args: ['server.js', '--mode', 'first'] } },
      { name: 'second', config: { command: 'python', args: ['server.py', '--port', '9000'] } }
    ])
    expect(selectMCPConfigImportServer(parsed!, 'second')?.config.args).toEqual([
      'server.py',
      '--port',
      '9000'
    ])
  })

  it('scopes shared prompt inputs to references in the selected server', () => {
    const parsed = parseMCPConfigImport(JSON.stringify({
      servers: {
        first: {
          command: 'node',
          args: ['server.js'],
          env: { TOKEN: '${input:first_token}', SHARED: '${input:shared_token}' }
        },
        second: {
          type: 'http',
          url: 'https://example.test',
          headers: { Authorization: '${input:second_token}', 'X-Shared': '${input:shared_token}' }
        }
      },
      inputs: [
        { id: 'first_token', description: 'First token', password: true },
        { id: 'second_token', description: 'Second token', password: true },
        { id: 'shared_token', description: 'Shared token', password: true },
        { id: 'standalone', description: 'Extra prompt', password: false }
      ]
    }))

    expect(selectMCPConfigImportServer(parsed!, 'first')).toMatchObject({
      inputs: [
        { id: 'first_token', description: 'First token', password: true },
        { id: 'shared_token', description: 'Shared token', password: true },
        { id: 'standalone', description: 'Extra prompt', password: false }
      ],
      standaloneInputs: [
        { id: 'standalone', description: 'Extra prompt', password: false }
      ],
      otherServerInputs: [
        { id: 'second_token', description: 'Second token', password: true }
      ]
    })
    expect(selectMCPConfigImportServer(parsed!, 'second')?.inputs.map(input => input.id))
      .toEqual(['second_token', 'shared_token', 'standalone'])
  })

  it('replaces sensitive supplied values with prompt references and omits the values', () => {
    const parsed = parseMCPConfigImport(JSON.stringify({
      servers: {
        secure: {
          command: 'node',
          args: ['server.js', '--token', 'very-secret-value'],
          env: { API_KEY: 'prefix-very-secret-value-suffix' }
        }
      },
      inputs: [{
        id: 'api_key',
        type: 'promptString',
        description: 'API key',
        password: true,
        value: 'very-secret-value'
      }]
    }))

    expect(JSON.stringify(parsed)).not.toContain('very-secret-value')
    expect(parsed?.servers[0].config).toEqual({
      command: 'node',
      args: ['server.js', '--token', '${input:api_key}'],
      env: { API_KEY: 'prefix-${input:api_key}-suffix' }
    })
    expect(parsed?.inputs).toEqual([{
      id: 'api_key',
      type: 'promptString',
      description: 'API key',
      password: true
    }])
  })

  it('redacts sensitive values from input ids and descriptions and remaps references', () => {
    const parsed = parseMCPConfigImport(JSON.stringify({
      servers: {
        secure: {
          command: 'node',
          args: ['${input:token-supersecret}']
        }
      },
      inputs: [{
        id: 'token-supersecret',
        description: 'Paste supersecret into this field',
        password: true,
        value: 'supersecret'
      }]
    }))

    expect(JSON.stringify(parsed)).not.toContain('supersecret')
    const input = parsed?.inputs[0]
    expect(input?.id).not.toContain('supersecret')
    expect(input?.description).not.toContain('supersecret')
    expect(parsed?.servers[0].config.args).toEqual([`\${input:${input?.id}}`])
  })

  it('accepts a direct server config and rejects invalid imports or missing selections', () => {
    expect(parseMCPConfigImport('not json')).toBeNull()
    expect(parseMCPConfigImport('{"mcpServers":{}}')).toBeNull()

    const parsed = parseMCPConfigImport('{"command":"node","args":["server.js"]}')
    expect(parsed?.servers[0].name).toBe('imported-server')
    expect(selectMCPConfigImportServer(parsed!, 'unknown')).toBeNull()
  })

  it('rejects malformed wrappers, server entries, fields, and unusable direct configs', () => {
    const invalidImports = [
      '{"mcpServers":[]}',
      '{"servers":null}',
      '{"mcpServers":{"bad":"not a config"}}',
      '{"servers":{"bad":{"command":"node","args":"not-an-array"}}}',
      '{"servers":{"bad":{"command":"node","env":{"TOKEN":12}}}}',
      '{"servers":{"bad":{"type":"http","url":"https://example.test","headers":[]}}}',
      '{"servers":{"bad":{"command":"node","headers":{"Authorization":false}}}}',
      '{"command":"node","args":[1]}',
      '{"command":"","args":[]}',
      '{"url":"not a URL"}',
      '{"url":"file:///tmp/server"}',
      '{"name":"missing-command-and-url"}'
    ]

    invalidImports.forEach(content => {
      expect(parseMCPConfigImport(content), content).toBeNull()
    })
  })
})
