import type { MCPConfig, MCPInput } from './mcpBadgeGenerator'

export type MCPConfigJsonValue =
  | string
  | number
  | boolean
  | null
  | MCPConfigJsonValue[]
  | { [key: string]: MCPConfigJsonValue }

export interface ImportedMCPConfig {
  name: string
  config: MCPConfig
}

export interface ParsedMCPConfigImport {
  servers: ImportedMCPConfig[]
  inputs: MCPInput[]
}

export interface SelectedMCPConfigImportServer extends ImportedMCPConfig {
  inputs: MCPInput[]
  standaloneInputs: MCPInput[]
  otherServerInputs: MCPInput[]
}

const INPUT_REFERENCE_PATTERN = /\$\{input:([^}]+)\}/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(item => typeof item === 'string')
}

function isValidServerConfig(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false
  }

  if (value.name !== undefined && typeof value.name !== 'string') return false
  if (value.type !== undefined && typeof value.type !== 'string') return false
  if (value.command !== undefined && (
    typeof value.command !== 'string' || value.command.trim().length === 0
  )) return false
  if (value.url !== undefined) {
    if (typeof value.url !== 'string' || value.url.trim().length === 0) return false
    try {
      const url = new URL(value.url)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    } catch {
      return false
    }
  }
  if (value.args !== undefined && (
    !Array.isArray(value.args) || !value.args.every(argument => typeof argument === 'string')
  )) return false
  if (value.env !== undefined && !isStringRecord(value.env)) return false
  if (value.headers !== undefined && !isStringRecord(value.headers)) return false

  return (
    (typeof value.command === 'string' && value.command.trim().length > 0) ||
    (typeof value.url === 'string' && value.url.trim().length > 0)
  )
}

function replaceSensitiveValues(
  value: string,
  sensitiveValues: Array<{ value: string; placeholder?: string }>,
  replacement: (secret: { value: string; placeholder?: string }) => string
): string {
  return [...sensitiveValues]
    .sort((left, right) => right.value.length - left.value.length)
    .reduce((sanitized, secret) => (
      sanitized.split(secret.value).join(replacement(secret))
    ), value)
}

function makeSafeInputId(
  index: number,
  sensitiveValues: string[],
  usedIds: Set<string>
): string | null {
  const characters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let safeCharacter = Array.from(characters).find(character => (
    !sensitiveValues.some(secret => secret.includes(character))
  ))
  for (let codePoint = 0xe000; !safeCharacter && codePoint <= 0xf8ff; codePoint++) {
    const character = String.fromCodePoint(codePoint)
    if (!sensitiveValues.some(secret => secret.includes(character))) {
      safeCharacter = character
    }
  }

  if (!safeCharacter) return null

  const character = safeCharacter
  let safeId = character.repeat(index + 1)
  while (usedIds.has(safeId)) {
    safeId += character
  }
  return safeId
}

function parseInputs(value: unknown): {
  inputs: MCPInput[]
  sensitiveValues: Array<{ value: string; placeholder?: string }>
  inputIdMap: Map<string, string>
} | null {
  if (value === undefined) {
    return { inputs: [], sensitiveValues: [], inputIdMap: new Map() }
  }
  if (!Array.isArray(value)) return null

  const candidates: Array<{
    id: string
    description: string
    password: boolean
    values: string[]
  }> = []
  const seenIds = new Set<string>()

  for (const candidate of value) {
    if (
      !isRecord(candidate) ||
      typeof candidate.id !== 'string' ||
      !candidate.id.trim() ||
      (candidate.type !== undefined && candidate.type !== 'promptString') ||
      (candidate.description !== undefined && typeof candidate.description !== 'string') ||
      (candidate.password !== undefined && typeof candidate.password !== 'boolean')
    ) {
      return null
    }

    const id = candidate.id
    if (seenIds.has(id)) return null
    seenIds.add(id)

    const password = candidate.password !== false
    const rawInputValues = ['value', 'default', 'defaultValue']
      .map(key => candidate[key])
    if (password && rawInputValues.some(secret => secret !== undefined && typeof secret !== 'string')) {
      return null
    }
    const values = password
      ? rawInputValues
        .filter((secret): secret is string => typeof secret === 'string' && secret.length > 0)
      : []
    candidates.push({
      id,
      description: typeof candidate.description === 'string' ? candidate.description : '',
      password,
      values
    })
  }

  const allValues = candidates.flatMap(candidate => candidate.values)
  const inputIdMap = new Map<string, string>()
  const usedIds = new Set<string>()
  const inputs: MCPInput[] = []
  for (const [index, candidate] of candidates.entries()) {
    let safeId = candidate.id
    if (
      usedIds.has(safeId) ||
      allValues.some(secret => safeId.includes(secret))
    ) {
      const generatedId = makeSafeInputId(index, allValues, usedIds)
      if (!generatedId) return null
      safeId = generatedId
    }

    usedIds.add(safeId)
    inputIdMap.set(candidate.id, safeId)
    inputs.push({
      id: safeId,
      type: 'promptString' as const,
      description: replaceSensitiveValues(
        candidate.description,
        allValues.map(secret => ({ value: secret })),
        () => '[redacted]'
      ),
      password: candidate.password
    })
  }

  const sensitiveValues = candidates.flatMap(candidate => (
    candidate.values.map(secret => ({
      value: secret,
      placeholder: `\${input:${inputIdMap.get(candidate.id) || candidate.id}}`
    }))
  ))

  return { inputs, sensitiveValues, inputIdMap }
}

function sanitizeConfigValue(
  value: unknown,
  sensitiveValues: Array<{ value: string; placeholder?: string }>,
  inputIdMap: Map<string, string>
): MCPConfigJsonValue | undefined {
  if (typeof value === 'string') {
    const remappedReferences = value.replace(INPUT_REFERENCE_PATTERN, (_reference, id: string) => (
      `\${input:${inputIdMap.get(id) || id}}`
    ))
    return replaceSensitiveValues(
      remappedReferences,
      sensitiveValues,
      secret => secret.placeholder || '[redacted]'
    )
  }
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value
  }
  if (Array.isArray(value)) {
    return value
      .map(item => sanitizeConfigValue(item, sensitiveValues, inputIdMap))
      .filter((item): item is MCPConfigJsonValue => item !== undefined)
  }
  if (isRecord(value)) {
    const sanitized: Record<string, MCPConfigJsonValue> = {}
    for (const [key, nestedValue] of Object.entries(value)) {
      const cleanValue = sanitizeConfigValue(nestedValue, sensitiveValues, inputIdMap)
      if (cleanValue !== undefined) {
        Object.defineProperty(sanitized, key, {
          value: cleanValue,
          enumerable: true,
          configurable: true,
          writable: true
        })
      }
    }
    return sanitized
  }
  return undefined
}

function parseServerEntries(value: unknown): ImportedMCPConfig[] | null {
  if (!isRecord(value)) {
    return null
  }

  const entries = Object.entries(value)
  if (entries.length === 0 || entries.some(([, config]) => !isValidServerConfig(config))) {
    return null
  }

  return entries.map(([name, config]) => ({ name, config: config as MCPConfig }))
}

function collectInputReferences(value: unknown, references: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(INPUT_REFERENCE_PATTERN)) {
      references.add(match[1])
    }
  } else if (Array.isArray(value)) {
    value.forEach(item => collectInputReferences(item, references))
  } else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(item => collectInputReferences(item, references))
  }
}

/**
 * Parse common MCP import formats without selecting a server or emitting logs.
 * Sensitive input values are replaced with MCP prompt references before configs
 * are returned.
 */
export function parseMCPConfigImport(content: string): ParsedMCPConfigImport | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return null
  }

  if (!isRecord(parsed)) {
    return null
  }

  const hasMcpServers = Object.hasOwn(parsed, 'mcpServers')
  const hasServers = Object.hasOwn(parsed, 'servers')
  if (
    (hasMcpServers && !isRecord(parsed.mcpServers)) ||
    (hasServers && !isRecord(parsed.servers))
  ) {
    return null
  }

  const mcpServers = hasMcpServers ? parseServerEntries(parsed.mcpServers) : undefined
  const serversWrapper = hasServers ? parseServerEntries(parsed.servers) : undefined
  if (
    (hasMcpServers && !mcpServers) ||
    (hasServers && !serversWrapper)
  ) {
    return null
  }

  const servers = mcpServers || serversWrapper || (
    isValidServerConfig(parsed)
      ? [{ name: typeof parsed.name === 'string' ? parsed.name : 'imported-server', config: parsed as MCPConfig }]
      : []
  )
  if (servers.length === 0) return null

  const parsedInputs = parseInputs(parsed.inputs)
  if (!parsedInputs) return null
  const sanitizedServers = servers.map(server => ({
    ...server,
    config: sanitizeConfigValue(
      server.config,
      parsedInputs.sensitiveValues,
      parsedInputs.inputIdMap
    ) as MCPConfig
  }))

  return { servers: sanitizedServers, inputs: parsedInputs.inputs }
}

/**
 * Select one server and include its referenced inputs and globally standalone prompts.
 * Inputs referenced only by other servers remain available separately.
 */
export function selectMCPConfigImportServer(
  parsed: ParsedMCPConfigImport,
  serverName: string
): SelectedMCPConfigImportServer | null {
  const server = parsed.servers.find(candidate => candidate.name === serverName)
  if (!server) {
    return null
  }

  const references = new Set<string>()
  collectInputReferences(server.config, references)
  const otherServerReferences = new Set<string>()
  parsed.servers
    .filter(candidate => candidate.name !== serverName)
    .forEach(candidate => collectInputReferences(candidate.config, otherServerReferences))

  return {
    ...server,
    inputs: parsed.inputs.filter(input => (
      references.has(input.id) ||
      (!references.has(input.id) && !otherServerReferences.has(input.id))
    )),
    standaloneInputs: parsed.inputs.filter(input => (
      !references.has(input.id) && !otherServerReferences.has(input.id)
    )),
    otherServerInputs: parsed.inputs.filter(input => (
      !references.has(input.id) && otherServerReferences.has(input.id)
    ))
  }
}
