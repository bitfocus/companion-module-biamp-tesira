import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setImmediate } from 'node:timers/promises'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { parseRangeOverrides } from '../dist/range-overrides.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { detectLoginPrompt } from '../dist/login-prompt.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { UpgradeScripts } from '../dist/upgrades.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { formatConnectionStatus } from '../dist/connection-status.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { UpdateActions } from '../dist/actions.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { UpdateFeedbacks } from '../dist/feedbacks.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { UpdatePresets } from '../dist/presets.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { getTemplateById } from '../dist/protocol.js'
// eslint-disable-next-line n/no-unpublished-import -- tests exercise the compiled module output
import { scaleTesiraLevelValue, scaleTesiraMeterValue, TESIRA_METER_SCALE } from '../dist/meter-scale.js'
import ModuleInstance from '../dist/main.js'

test('parses every documented comma-separated level range override', () => {
	const ranges = parseRangeOverrides('Lobby_Level=-80:12, Podium_Level=-40:0')

	assert.deepEqual(ranges.get('Lobby_Level'), { min: -80, max: 12 })
	assert.deepEqual(ranges.get('Podium_Level'), { min: -40, max: 0 })
	assert.equal(ranges.size, 2)
})

test('ignores malformed and reversed level range overrides', () => {
	const ranges = parseRangeOverrides('MissingRange=,Reversed=12:-80,Valid=-20:5')

	assert.deepEqual([...ranges], [['Valid', { min: -20, max: 5 }]])
})

// Companion 5 hands upgrade scripts every option as { isExpression, value }
const v = (value) => ({ isExpression: false, value })
const runUpgrades = (actions, scripts = UpgradeScripts) => {
	const updated = new Set()
	for (const script of scripts) {
		const result = script({}, { config: null, secrets: null, actions, feedbacks: [] })
		for (const action of result.updatedActions) updated.add(action)
	}
	return [...updated]
}

test('migrates the legacy subscription attribute into the custom attribute fields', () => {
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'subscribeParameter',
		options: {
			instanceID: v('Lobby_Level'),
			attribute: v('level'),
			index: v(1),
			customvar: v('lobby_level'),
		},
	}

	const updated = runUpgrades([action])

	assert.equal(updated.length, 1)
	assert.equal(action.actionId, 'subscribe_helper')
	assert.deepEqual(action.options, {
		instanceTag: v('Lobby_Level'),
		templateId: v('custom'),
		customAttribute: v('level'),
		index1: v('1'),
		variableName: v('lobby_level'),
	})
})

test('migrates v3 custom attribute subscription buttons in the second upgrade script', () => {
	// Created under v3: the first script has already run for this connection
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'subscribe_helper',
		options: { instanceTag: v('Lobby_Level'), attribute: v('mute'), index1: v('1'), variableName: v('lobby_mute') },
	}

	const updated = runUpgrades([action], UpgradeScripts.slice(1))

	assert.equal(updated.length, 1)
	assert.deepEqual(action.options, {
		instanceTag: v('Lobby_Level'),
		templateId: v('custom'),
		customAttribute: v('mute'),
		index1: v('1'),
		variableName: v('lobby_mute'),
	})
})

test('maps the v3 meter preset template id onto the corrected id', () => {
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'subscribe_helper',
		options: { instanceTag: v('Meter1'), templateId: v('audio_meter_peak_rms__level'), variableName: v('m') },
	}

	runUpgrades([action], UpgradeScripts.slice(1))

	assert.deepEqual(action.options.templateId, v('audio_meter_peak_rms___level'))
	assert.ok(getTemplateById(action.options.templateId.value))
})

test('keeps the hold interval as a wrapped number when upgrading hold buttons', () => {
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'incFaderLevelTimer',
		options: { instanceID: v('Lobby_Level'), amount: v(1), rate: v(250) },
	}

	runUpgrades([action])

	assert.equal(action.actionId, 'level_hold_start')
	assert.deepEqual(action.options.intervalMs, v(250))
	assert.equal(action.options.rate, undefined)
	assert.deepEqual(action.options.instanceTag, v('Lobby_Level'))
	assert.deepEqual(action.options.amount, v('1'))
})

test('falls back to 500 ms for an unreadable hold interval', () => {
	const action = { id: 'a', controlId: 'c', actionId: 'incFaderLevelTimer', options: { rate: v('fast') } }

	runUpgrades([action])

	assert.deepEqual(action.options.intervalMs, v(500))
})

test('leaves expression options untouched during upgrades', () => {
	const expression = { isExpression: true, value: '$(local:rate) * 2' }
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'incFaderLevelTimer',
		options: { rate: expression, amount: { isExpression: true, value: '$(local:step)' } },
	}

	runUpgrades([action])

	assert.deepEqual(action.options.intervalMs, expression)
	assert.deepEqual(action.options.amount, { isExpression: true, value: '$(local:step)' })
})

test('keeps the legacy unsubscribe attribute unchanged', () => {
	const action = {
		id: 'a',
		controlId: 'c',
		actionId: 'unsubscribeParameter',
		options: {
			attribute: v('mute'),
			index: v(1),
			customvar: v('lobby_mute'),
		},
	}

	runUpgrades([action])

	assert.equal(action.actionId, 'unsubscribe_helper')
	assert.deepEqual(action.options.attribute, v('mute'))
	assert.deepEqual(action.options.index1, v('1'))
})

test('recognizes both bare and device-prefixed Tesira login prompts', () => {
	assert.equal(detectLoginPrompt('login: '), 'username')
	assert.equal(detectLoginPrompt('HomeStudioTesira login: '), 'username')
	assert.equal(detectLoginPrompt('TesiraServerFeldmanBallRoom login: '), 'username')
	assert.equal(detectLoginPrompt('Password: '), 'password')
})

test('only recognizes login prompts at the end of the current line', () => {
	assert.equal(detectLoginPrompt('login: not a prompt'), undefined)
	assert.equal(detectLoginPrompt('Welcome to the Tesira Text Protocol Server...'), undefined)
})

test('reports all command and polling connection states', () => {
	assert.equal(formatConnectionStatus(false, false), 'Disconnected')
	assert.equal(formatConnectionStatus(true, false), 'Control connected; polling unavailable')
	assert.equal(formatConnectionStatus(false, true), 'Polling connected; control unavailable')
	assert.equal(formatConnectionStatus(true, true), 'Connected')
})

test('encodes visual feedback buffers for Companion 5 and respects wide button dimensions', async () => {
	let definitions
	const instance = {
		config: {},
		getAliases: () => [],
		getLiveAliasRange: () => undefined,
		getLiveLevelRange: () => undefined,
		getLiveMeterRange: () => undefined,
		getLevelRangeOverrides: () => new Map(),
		getDynamicVariableValue: () => undefined,
		setFeedbackDefinitions: (value) => {
			definitions = value
		},
	}

	UpdateFeedbacks(instance)
	const feedback = definitions.vu_meter_vertical

	const result = await feedback.callback(
		{
			options: { source: '-20', instanceTag: '', min: -90, max: 20, padding: 2 },
			image: { width: 144, height: 58 },
		},
		{ parseVariablesInString: async (value) => value },
	)

	assert.equal(typeof result.imageBuffer, 'string')
	assert.equal(Buffer.from(result.imageBuffer, 'base64').length, 144 * 58 * 4)
	assert.deepEqual(result.imageBufferEncoding, { pixelFormat: 'ARGB' })
	assert.deepEqual(result.imageBufferPosition, { x: 0, y: 0, width: 144, height: 58 })
})

test('always publishes a numeric first-channel variable for native gauges', () => {
	const values = new Map()
	const ensuredVariables = []
	const instance = {
		dynamicVariableValues: values,
		levelVariableInstanceTags: new Map(),
		lastResponseNumeric: '',
		ensureVariable: (name) => ensuredVariables.push(name),
		updateVariables: () => undefined,
	}

	ModuleInstance.prototype.storeValueTokens.call(instance, 'meter_1', ['-30.2'], false, true)

	assert.equal(values.get('meter_1'), '-30.2')
	assert.equal(values.get('meter_1_1'), '-30.2')
	assert.equal(values.get('meter_1_scaled'), String(scaleTesiraMeterValue(-30.2)))
	assert.ok(ensuredVariables.includes('meter_1_1'))
	assert.ok(ensuredVariables.includes('meter_1_scaled'))
})

test('publishes a normalized level variable after learning the Tesira range', () => {
	const values = new Map()
	const instance = {
		dynamicVariableValues: values,
		levelVariableInstanceTags: new Map([['level_1', 'Level1']]),
		lastResponseNumeric: '',
		getLiveLevelRange: () => ({ min: -40, max: 0 }),
		getLevelRangeOverrides: ModuleInstance.prototype.getLevelRangeOverrides,
		ensureVariable: () => undefined,
		storeScaledLevelValue: ModuleInstance.prototype.storeScaledLevelValue,
		updateVariables: () => undefined,
	}

	ModuleInstance.prototype.storeValueTokens.call(instance, 'level_1', ['-10'], false, true)
	assert.equal(values.get('level_1_scaled'), String(scaleTesiraLevelValue(-10, -40, 0)))
})

test('publishes an initial level gauge value before live range discovery', () => {
	const values = new Map()
	const instance = {
		config: { levelRangeOverrides: 'OverrideLevel=-40:0' },
		dynamicVariableValues: values,
		getLiveLevelRange: () => undefined,
		getLevelRangeOverrides: ModuleInstance.prototype.getLevelRangeOverrides,
		ensureVariable: () => undefined,
	}

	ModuleInstance.prototype.storeScaledLevelValue.call(instance, 'default_level', 'DefaultLevel', '-44')
	assert.equal(values.get('default_level_scaled'), String(scaleTesiraLevelValue(-44, -100, 12)))

	ModuleInstance.prototype.storeScaledLevelValue.call(instance, 'override_level', 'OverrideLevel', '-10')
	assert.equal(values.get('override_level_scaled'), String(scaleTesiraLevelValue(-10, -40, 0)))
})

test('maps Tesira VU and peak markings onto equal visual steps', () => {
	TESIRA_METER_SCALE.forEach((db, index) => assert.equal(scaleTesiraMeterValue(db), index))
	assert.equal(scaleTesiraMeterValue('not-a-number'), 0)
	assert.equal(scaleTesiraMeterValue(-100), 0)
	assert.equal(scaleTesiraMeterValue(100), 12)
})

test('only probes live min and max bounds for level controls', () => {
	const commands = []
	const instance = {
		getLiveLevelRange: () => undefined,
		getLevelRangeOverrides: () => new Map(),
		addPollingCommand: (...args) => commands.push(args),
		doPolling: () => undefined,
	}

	ModuleInstance.prototype.queueRangeProbeForInstance.call(instance, 'AudioMeter1', 'meter')
	assert.equal(commands.length, 0)

	ModuleInstance.prototype.queueRangeProbeForInstance.call(instance, 'Level1', 'level')
	assert.equal(commands.length, 2)
	assert.match(commands[0][0], /get minLevel 1$/)
	assert.match(commands[1][0], /get maxLevel 1$/)
})

test('uses scalable native gauges below image and text layers in Companion 5 presets', () => {
	let structure
	let definitions
	const instance = {
		label: 'tesira-test',
		config: {},
		getAliases: () => ['Lobby_Level', 'Lobby_Meter', 'Lobby_GainReduction', 'PeakMeter1'],
		getLiveLevelRange: () => undefined,
		getLiveMeterRange: () => undefined,
		getLevelRangeOverrides: () => new Map(),
		getDynamicVariableValue: () => undefined,
		setPresetDefinitions: (sections, value) => {
			structure = sections
			definitions = value
		},
	}

	UpdatePresets(instance)

	assert.ok(structure.length > 0)
	for (const preset of Object.values(definitions)) {
		for (const step of preset.steps ?? []) {
			for (const action of [...(step.down ?? []), ...(step.up ?? [])]) {
				if (action.actionId !== 'subscribe_helper' || action.options.templateId === 'custom') continue
				assert.ok(
					getTemplateById(action.options.templateId),
					`${preset.name}: ${action.options.templateId} must be a valid subscription template`,
				)
			}
		}
	}
	const gaugePresets = Object.values(definitions).filter((preset) => preset.type === 'layered')
	assert.ok(gaugePresets.length > 0)

	for (const preset of gaugePresets) {
		const types = preset.elements.map((element) => element.type)
		const firstGauge = types.indexOf('gauge')
		const image = types.indexOf('image')
		const text = types.indexOf('text')
		assert.ok(firstGauge > types.indexOf('box'), `${preset.name}: gauge must be above background`)
		assert.ok(firstGauge < image, `${preset.name}: gauge must be below image`)
		assert.ok(image < text, `${preset.name}: image must be below text`)
		for (const gauge of preset.elements.filter((element) => element.type === 'gauge')) {
			assert.equal(gauge.value.isExpression, true)
			assert.match(gauge.value.value, /^\+\(/)
		}
		assert.equal(
			preset.feedbacks.some((feedback) => feedback.feedbackId.includes('meter')),
			false,
		)
	}

	const levelText = definitions.manual_level_meter.elements.find((element) => element.type === 'text')
	assert.equal(levelText.fontsize, 20)
	assert.equal(levelText.text.isExpression, true)
	assert.match(levelText.text.value, /toFixed\(.+, 1\)/)
	assert.match(levelText.text.value, /' dB'/)
	assert.equal(definitions.manual_refresh.style.size, 15)
	for (const preset of Object.values(definitions)) {
		if (preset.type !== 'simple' || preset.style?.size === undefined) continue
		const size = preset.style.size
		assert.ok(size === 'auto' || Number.isFinite(size), `${preset.name}: invalid text size ${size}`)
	}

	const sectionNames = structure.map((section) => section.name)
	assert.deepEqual(
		sectionNames,
		[...sectionNames].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
	)
	assert.equal(new Set(structure.map((section) => section.id)).size, structure.length)

	const knobLevelGauge = definitions.manual_level_rotary.elements.find((element) => element.id === 'tesira-level-gauge')
	assert.equal(knobLevelGauge.opacity, 60)
	assert.equal(knobLevelGauge.min, 0)
	assert.equal(knobLevelGauge.max, 100)
	assert.match(knobLevelGauge.value.value, /=== ''/)
	assert.match(knobLevelGauge.value.value, /manual_level_1_scaled/)
	assert.doesNotMatch(knobLevelGauge.value.value, /minLevel|maxLevel/)
	const knobVuGauge = definitions.manual_level_rotary.elements.find((element) => element.id === 'tesira-vu-gauge')
	assert.match(knobVuGauge.value.value, /manual_meter_1_scaled\)/)
	assert.doesNotMatch(knobVuGauge.value.value, /manual_meter_1_1/)
	assert.equal(knobVuGauge.min, 0)
	assert.equal(knobVuGauge.max, 12)
	assert.deepEqual(
		knobVuGauge.stops.map((stop) => stop.value),
		[0, 6, 6, 10, 10],
	)
	assert.equal(typeof knobVuGauge.stops[1].value, 'number')
	const horizontalVu = definitions.alias_vu_horizontal_Lobby_Meter.elements.find(
		(element) => element.id === 'tesira-horizontal-vu-gauge',
	)
	assert.equal(horizontalVu.orientation, 'horizontal')
	assert.match(horizontalVu.value.value, /Lobby_Meter_meter_1_scaled\)/)
	assert.doesNotMatch(horizontalVu.value.value, /Lobby_Meter_meter_1_1/)
	const peakVu = definitions.alias_vu_horizontal_PeakMeter1.elements.find(
		(element) => element.id === 'tesira-horizontal-vu-gauge',
	)
	assert.equal(peakVu.min, 0)
	assert.equal(peakVu.max, 12)
	assert.ok(structure.some((section) => section.name === '08 Horizontal VU Meters (Discovered)'))

	const knobMute = definitions.manual_level_rotary.feedbacks.find((feedback) => feedback.feedbackId === 'mute_state')
	assert.ok(knobMute)
	const backgroundOverride = knobMute.styleOverrides.find(
		(override) => override.elementId === 'tesira-background' && override.elementProperty === 'color',
	)
	assert.deepEqual(backgroundOverride.override, { isExpression: false, value: 0xb40000 })
})

test('stops answering login prompts after the welcome banner and after a rejected password', () => {
	const sent = []
	const statuses = []
	const socket = { isConnected: true, send: (data) => sent.push(data) }
	const instance = {
		config: { loginUsername: 'admin' },
		secrets: { loginPassword: 'secret' },
		log: () => undefined,
		updateVariables: () => undefined,
		syncConnectionStatus: (status, message) => statuses.push([status, message]),
	}
	const respond = (buffer, login) =>
		ModuleInstance.prototype.respondToLoginPrompt.call(instance, buffer, socket, 'command', login)
	const newLogin = () => ({ welcomed: false, prompts: { username: 0, password: 0 }, failed: false })

	// Complete lines received before the prompt are kept
	let login = newLogin()
	assert.equal(respond('banner line\nlogin: ', login), 'banner line\n')
	assert.equal(respond('Password: ', login), '')
	assert.deepEqual(sent, ['admin\n', 'secret\n'])

	// After the welcome banner, data ending in "password:" is not a prompt
	login.welcomed = true
	assert.equal(respond('"label":"Enter password: ', login), '"label":"Enter password: ')
	assert.equal(sent.length, 2)

	// A second password prompt means the password was rejected
	login = newLogin()
	respond('Password: ', login)
	respond('Password: ', login)
	assert.equal(login.failed, true)
	assert.equal(statuses.at(-1)[0], 'authentication_failure')
	assert.equal(sent.length, 3)
	assert.equal(respond('Password: ', login), '')
	assert.equal(sent.length, 3)
})

test(
	'serializes polling and discards a timed-out session before issuing the next query',
	{ timeout: 5000 },
	async () => {
		const requests = []
		const clients = new Set()
		let sessionCount = 0
		const server = createServer((client) => {
			clients.add(client)
			client.on('error', () => undefined)
			client.on('close', () => clients.delete(client))
			const session = ++sessionCount
			let buffer = ''
			client.setEncoding('utf8')
			client.write('Welcome to the Tesira Text Protocol Server\r\n')
			client.on('data', (chunk) => {
				buffer += chunk
				const lines = buffer.split('\n')
				buffer = lines.pop()
				for (const line of lines) {
					requests.push([session, line])
					if (line === 'LEVEL get minLevel 1') {
						client.write('unrelated text\r\n')
					} else {
						client.write('+OK "value":-6\r\n')
					}
				}
			})
		})
		server.listen(0, '127.0.0.1')
		await once(server, 'listening')

		const instance = Object.assign(Object.create(ModuleInstance.prototype), {
			config: { host: '127.0.0.1', port: server.address().port, pollingInterval: 1000 },
			pollTimeoutMs: 100,
			trackedPolling: new Map(),
			ensureVariable: () => undefined,
			syncConnectionStatus: () => undefined,
			log: () => undefined,
		})
		const response = new Promise((resolve) => {
			instance.parseOkValue = (line, command) => resolve([line, command.variableId])
		})

		try {
			instance.addPollingCommand('LEVEL get minLevel 1', 'range', false, true)
			instance.addPollingCommand('LEVEL get level 1', 'level', false, true)
			instance.initPollingSocket()
			// Bound the wait independently so cleanup also runs on a failing implementation.
			const wait = AbortSignal.timeout(1500)
			const cancelled = once(wait, 'abort').then(() => assert.fail('Timed out waiting for the level reply'))
			assert.deepEqual(await Promise.race([response, cancelled]), ['+OK "value":-6', 'level'])
			await setImmediate()
			assert.deepEqual(requests, [
				[1, 'LEVEL get minLevel 1'],
				[2, 'LEVEL get level 1'],
			])
			assert.equal(instance.trackedPolling.size, 0)
		} finally {
			instance.closeConnections()
			for (const client of clients) client.destroy()
			await new Promise((resolve) => server.close(resolve))
		}
	},
)

test('retains semicolon and newline range overrides from v3', () => {
	assert.deepEqual(
		[...parseRangeOverrides('Lobby=-80:12;Podium=-40:0\r\nMix=-60:10')],
		[
			['Lobby', { min: -80, max: 12 }],
			['Podium', { min: -40, max: 0 }],
			['Mix', { min: -60, max: 10 }],
		],
	)
})

test('upgrades a legacy meter range source while preserving explicit and expression options', () => {
	const legacy = {
		feedbackId: 'level_meter_horizontal',
		options: { source: v('$(tesira:Podium_Level_level_1)'), instanceTag: v('') },
	}
	const explicit = { ...legacy, options: { ...legacy.options, instanceTag: v('Other') } }
	const expression = {
		...legacy,
		options: { ...legacy.options, instanceTag: { isExpression: true, value: '$(local:tag)' } },
	}
	const result = UpgradeScripts[2]({}, { actions: [], feedbacks: [legacy, explicit, expression] })
	assert.deepEqual(result.updatedFeedbacks, [legacy])
	assert.deepEqual(legacy.options.instanceTag, v('Podium_Level'))
})

test('uses Audio Meter template scaling for a block and variable with no meter in their names', async () => {
	let actions
	const polls = []
	const instance = Object.assign(Object.create(ModuleInstance.prototype), {
		config: {},
		trackedSubscriptions: new Map(),
		levelVariableInstanceTags: new Map([['lobby_db', 'OldLevelBlock']]),
		dynamicVariableValues: new Map(),
		ensureVariable: () => undefined,
		updateVariables: () => undefined,
		sendCommand: () => undefined,
		addPollingCommand: (command) => polls.push(command),
		doPolling: () => undefined,
		setActionDefinitions: (definitions) => {
			actions = definitions
		},
	})
	UpdateActions(instance)
	await actions.subscribe_helper.callback({
		options: {
			instanceTag: 'Lobby_AM',
			templateId: 'audio_meter_peak_rms___level',
			index1: '1',
			variableName: 'lobby_db',
			getInitial: true,
		},
	})
	assert.deepEqual(polls, ['Lobby_AM get level 1'])
	instance.storeValueTokens('lobby_db', ['-20'], false)
	assert.equal(instance.dynamicVariableValues.get('lobby_db_scaled'), String(scaleTesiraMeterValue(-20)))
})

test('falls back to the factory password only when the configured secret is absent', () => {
	const passwords = []
	const socket = { isConnected: true, send: (password) => passwords.push(password) }
	const state = () => ({ welcomed: false, prompts: { username: 0, password: 0 }, failed: false })
	const instance = { log: () => undefined, updateVariables: () => undefined }
	ModuleInstance.prototype.respondToLoginPrompt.call(instance, 'Password: ', socket, 'command', state())
	instance.secrets = { loginPassword: '' }
	ModuleInstance.prototype.respondToLoginPrompt.call(instance, 'Password: ', socket, 'command', state())
	assert.deepEqual(passwords, ['default\n', '\n'])
})

test('uses the crosspoint attribute of the selected mixer block', async () => {
	let actions
	const sent = []
	UpdateActions({ setActionDefinitions: (d) => (actions = d), sendCommand: (command) => sent.push(command) })
	const action = actions.matrix_crosspoint
	assert.equal(action.options.find(({ id }) => id === 'mixerType').default, 'matrix')

	for (const mixerType of ['matrix', 'standard']) {
		for (const state of ['true', 'false', 'toggle', 'get']) {
			await action.callback({ options: { instanceTag: 'Mixer1', mixerType, input: '1', output: '2', state } })
		}
	}
	assert.deepEqual(sent, [
		'Mixer1 set crosspointLevelState 1 2 true',
		'Mixer1 set crosspointLevelState 1 2 false',
		'Mixer1 toggle crosspointLevelState 1 2',
		'Mixer1 get crosspointLevelState 1 2',
		'Mixer1 set crosspoint 1 2 true',
		'Mixer1 set crosspoint 1 2 false',
		'Mixer1 toggle crosspoint 1 2',
		'Mixer1 get crosspoint 1 2',
	])
})

test('keeps saved crosspoint buttons on the Standard Mixer attribute', () => {
	const saved = { id: 'a', controlId: 'c', actionId: 'matrix_crosspoint', options: { state: v('toggle') } }
	const chosen = { id: 'b', controlId: 'c', actionId: 'matrix_crosspoint', options: { mixerType: v('matrix') } }

	assert.deepEqual(runUpgrades([saved, chosen]), [saved])
	assert.deepEqual(saved.options.mixerType, v('standard'))
	assert.deepEqual(chosen.options.mixerType, v('matrix'))
})
