import { environmentCommandForms } from './environment-forms.js'
import { RLV_PROFILES, type RlvProfile } from './profiles.js'

export type RlvComparison = 'shared' | 'confirmed difference' | 'version/setting dependent' | 'not specified'
/** State-only never implies that a viewer action is enforced. */
export type RlvSupportDepth = 'unsupported' | 'state-only' | 'enforced'
export interface RlvCommandForm {
  readonly behaviour: string
  readonly type: 'add' | 'force' | 'reply'
  readonly support: RlvSupportDepth
  readonly option: 'none' | 'any'
}
/** Reference implementation version and symbols for this contract. */
export interface RlvEvidence {
  readonly implementation: string
  readonly file: string
  readonly symbols: readonly string[]
}
export interface RlvCommandProfile {
  /** Ordered command forms; only supported forms participate in discovery. */
  readonly commandForms?: readonly RlvCommandForm[]
  readonly support: RlvSupportDepth
  readonly coveredForms: readonly string[]
  readonly contract: string
  readonly evidence: RlvEvidence
}
export interface RlvCommandContract {
  readonly id: string
  readonly forms: readonly string[]
  readonly comparison: RlvComparison
  readonly wikiComparison: string
  readonly profiles: Readonly<Record<RlvProfile, RlvCommandProfile>>
  readonly tests: readonly string[]
}

type ProfileExtra = Partial<Omit<RlvCommandProfile, 'contract' | 'evidence'>> & { readonly file?: string }

const profileEntry = (
  profile: RlvProfile,
  defaultFile: string,
  symbols: readonly string[],
  contract: string,
  extra?: ProfileExtra,
): RlvCommandProfile => {
  const { file, ...rest } = extra ?? {}
  return {
    support: 'unsupported',
    coveredForms: [],
    contract,
    evidence: {
      implementation: `${RLV_PROFILES[profile].implementation} ${RLV_PROFILES[profile].implementationVersion}`,
      file: `indra/newview/${file ?? defaultFile}`,
      symbols,
    },
    ...rest,
  }
}

const kokua = (symbols: readonly string[], contract: string, extra?: ProfileExtra) =>
  profileEntry('rlv', 'RRInterface.cpp', symbols, contract, extra)
const firestorm = (file: string, symbols: readonly string[], contract: string, extra?: ProfileExtra) =>
  profileEntry('rlva', file, symbols, contract, extra)

const tests = ['packages/vitest/test/rlv-profiles.test.ts']
const withTests = (...extra: string[]) => [...tests, ...extra]

const cmdForms = (
  type: RlvCommandForm['type'],
  option: RlvCommandForm['option'],
  names: readonly string[],
  support: RlvSupportDepth = 'enforced',
): RlvCommandForm[] => names.map(behaviour => ({ behaviour, type, support, option }))
const replyForms = (...names: string[]) => cmdForms('reply', 'any', names)
const addNone = (...names: string[]) => cmdForms('add', 'none', names)
const addAny = (...names: string[]) => cmdForms('add', 'any', names)
const forceAny = (...names: string[]) => cmdForms('force', 'any', names)
const addAndForce = (...names: string[]) =>
  names.flatMap(behaviour => (['add', 'force'] as const).map(type => ({ behaviour, type, support: 'enforced' as const, option: 'any' as const })))
const addUnsupported = (...names: string[]) => cmdForms('add', 'any', names, 'unsupported')

/** Append forms and behavioral tests as commands ship. Version reporting is not conformance. */
export const RLV_MANIFEST: {
  readonly schemaVersion: 3
  readonly wiki: { readonly url: string }
  readonly settings: Readonly<Record<RlvProfile, readonly string[]>>
  readonly commands: readonly RlvCommandContract[]
} = {
  schemaVersion: 3,
  wiki: { url: 'https://wiki.secondlife.com/wiki/LSL_Protocol/RestrainedLoveAPI' },
  settings: {
    rlv: ['doNotQueueVersionRequests defaults true. Kokua time-based collection uses initialGarbageCollectionAdditionalWait=5000 and garbageCollectionAdditionalInterval=8000 milliseconds, added to minimum delays of 5000 and 2000 milliseconds. useNewGarbageCollectionTiming defaults true; false collects after 200 eligible frames and every frame thereafter. garbageCollectionFramesPerSecond defaults 60. garbageCollectionIgnoreFirstFullyVisible defaults true; false waits until firstFullyVisibleAt plus garbageCollectionFirstFullyVisibleDelay (15000 ms) or garbageCollectionFirstFullyVisibleTimeout (45000 ms after readiness), then starts the initial wait. Visibility and initial deadlines use the next strictly later virtual viewer frame. Frame mode ignores time and visibility settings. An explicit per-avatar blacklist preserves wire order and uses %f for force entries; query and notify commands remain available.'],
    rlva: ['rlvaNoSetEnv disables setenv add/remove through the dictionary; it is separate from the Kokua blacklist. Environment force and query forms follow the environment contract.', 'RlvSettings::isCompatibilityModeObject selects per-object API reporting; no emulator setting implemented.',
      'Attachment queries use RlvHideLockedAttachments=false; lock-filter setting overrides are unsupported.',
      'Force wear uses RLVaEnableSharedWear=true by default; inventory.sharedWear=false disables unnamed items. Legacy folder naming is enabled, the add prefix is + and the replace prefix is empty.',
      'Outfit queries use RlvHideLockedLayers=false and RLVaEnableSharedWear=true; overrides are unsupported and effective folded state is explicit.'],
  },
  commands: [
    ...['pay', 'buy'].map(behaviour => ({
      id: behaviour, forms: [`@${behaviour}=n|add|y|rem`], comparison: 'confirmed difference' as const,
      wikiComparison: behaviour === 'pay'
        ? 'RLVa pay blocks avatar payments, including the Pay menu on an attachment, which pays its wearer. Object payments, attachments included, use buy. Kokua has no pay handler.'
        : 'RLVa buy blocks object payments and all object sale types, including free purchases. Avatar payments use pay. Kokua has no buy handler.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand', 'RRInterface::add', 'RRInterface::remove'],
          'No payment or purchase restriction handler. Unknown wire rules remain inspectably unsupported and do not block these actions.',
          { commandForms: [] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canBuyObject', 'RlvActions::canPayObject', 'RlvActions::canPayAvatar'],
          behaviour === 'pay'
            ? 'No-option pay denies avatar payments. The Pay menu on an attachment pays its wearer without money events on the attachment. Add/remove aliases and per-issuer clear apply; options, secure variants and force forms are unsupported.'
            : 'No-option buy denies payments to objects and purchase requests for original, copy and contents sale types at every price. Allowed injected object payments deliver money to the running handlers of the paid prim, or of the root when the paid prim has none. Purchases capture sale type and price without money events; balances, settlement and inventory transfers are external. Options, secure variants and force forms are unsupported.',
          { support: 'enforced', coveredForms: [`@${behaviour}=n|add|y|rem`], commandForms: addNone(behaviour) }),
      }, tests: withTests('packages/vitest/test/rlv-pay.test.ts', 'packages/vitest/test/pay-object.test.ts'),
    })),
    {
      id: 'setgroup', forms: ['@setgroup=n|add|y|rem', '@setgroup:<group>=force', '@setgroup:<group>;<role>=force'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles lock user group activation and support forced activation by name or none. Kokua requires a full name and blocks force activation under every lock, including the issuer. RLVa also accepts member UUIDs, the null UUID, and case-insensitive name prefixes; exact matches win, otherwise the last membership match wins.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'LLGroupActions::activate'], 'Case-insensitive full group names and none. Any no-option setgroup lock blocks force and user changes. Unknown names are inert. The generic force handler strips a leading #RLV/. UUID and role selectors are unsupported.',
          { support: 'enforced', coveredForms: ['@setgroup=n|add|y|rem', '@setgroup:<name|none>=force'], commandForms: [...addNone('setgroup'), ...forceAny('setgroup')] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvForceHandler<RLV_BHVR_SETGROUP>::onCommand', 'RlvHandler::checkActiveGroupThrottle', 'RlvHandler::setActiveGroupRole', 'RlvActions::canChangeActiveGroup'], 'Member UUIDs, none/null UUID, and case-insensitive group name prefixes. Exact names win; otherwise the last membership match wins. Forces exempt the issuer lock and fail under other locks. Valid requests share a 60-second throttle, with one early request for the lock owner per interval. Optional role names match similarly, ordered by role UUID; missing roles leave the title unchanged. Group activation updates the avatar group used by LSL reads.',
          { support: 'enforced', coveredForms: ['@setgroup=n|add|y|rem', '@setgroup:<uuid|name|none>=force', '@setgroup:<uuid|name>;<role>=force'], commandForms: [...addNone('setgroup'), ...forceAny('setgroup')] }),
      }, tests: withTests('packages/vitest/test/rlv-group.test.ts'),
    },
    {
      id: 'getgroup', forms: ['@getgroup=<channel>'], comparison: 'shared',
      wikiComparison: 'Both profiles reply with the active group name, preserving its case, or the literal none when no group is active. Query options are ignored and ordinary reply-channel rules apply.',
      profiles: {
        rlv: kokua(['RRInterface::handleCommand'], 'Replies with the group name or none. Options are ignored; named reply dispatch precedes parameter kinds.',
          { support: 'enforced', coveredForms: ['@getgroup=<channel>'], commandForms: replyForms('getgroup') }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::processReplyCommand'], 'Replies with the group name or none, ignoring options.',
          { support: 'enforced', coveredForms: ['@getgroup=<channel>'], commandForms: replyForms('getgroup') }),
      }, tests: withTests('packages/vitest/test/rlv-group.test.ts'),
    },
    {
      id: 'setdebug', forms: ['@setdebug=n|add|y|rem'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles block debug forces from other issuers while permitting their own. Query replies and values survive removal and clear. Kokua enables atmospheric shaders when adding the lock unless NoSetEnv is enabled. RLVa hides writable controls in the settings editor.',
      profiles: {
        rlv: kokua(['RRInterface::add', 'RRInterface::force'], 'No-option lock blocks other issuers. Adding it enables atmospheric shaders unless NoSetEnv is configured.',
          { support: 'enforced', coveredForms: ['@setdebug=n|add|y|rem'], commandForms: addNone('setdebug') }),
        rlva: firestorm('rlvextensions.cpp', ['RlvExtGetSet::processCommand', 'RlvBehaviourToggleHandler<RLV_BHVR_SETDEBUG>::onCommandToggle'], 'No-option lock blocks other issuers debug forces. The fixture enforces command access; settings-editor windows are outside it.',
          { support: 'enforced', coveredForms: ['@setdebug=n|add|y|rem'], commandForms: addNone('setdebug') }),
      }, tests: withTests('packages/vitest/test/rlv-debug.test.ts'),
    },
    ...['avatarsex', 'renderresolutiondivisor', 'restrainedloveforbidgivetorlv', 'restrainedlovenosetenv', 'windlightuseatmosshaders'].map(setting => {
      const writable = ['avatarsex', 'renderresolutiondivisor'].includes(setting)
      const forms = [`@getdebug_${setting}=<channel>`, ...(writable ? [`@setdebug_${setting}:<value>=force`] : [])]
      const commandForms: RlvCommandForm[] = [...replyForms('getdebug_' + setting), ...(writable ? forceAny('setdebug_' + setting) : [])]
      return {
        id: 'debug-' + setting, forms, comparison: writable ? 'confirmed difference' as const : 'shared' as const,
        wikiComparison: 'Both profiles expose per-avatar debug values. Only AvatarSex and RenderResolutionDivisor are writable. Queries ignore options. Unknown setting queries return an empty reply; unknown and read-only forces cannot change a value.',
        profiles: {
          rlv: kokua(['RRInterface::RRInterface', 'RRInterface::getDebugSetting', 'RRInterface::forceDebugSetting'], 'Initial AvatarSex is 0, RenderResolutionDivisor is 1, atmosphere shaders are enabled, and the two permission settings default false. Writable values use atoi with unsigned storage. Permission queries reflect the configured viewer values.',
            { support: 'enforced', coveredForms: forms, commandForms }),
          rlva: firestorm('rlvextensions.cpp', ['RlvExtGetSet::RlvExtGetSet', 'RlvExtGetSet::onGetDebug', 'RlvExtGetSet::onSetDebug', 'RlvExtGetSet::onSetPseudoDebug'], 'Initial effective AvatarSex is supplied by the fixture, default 0. RenderResolutionDivisor defaults 1 and accepts unsigned decimal prefixes, including signed text within unsigned magnitude. Invalid values leave it unchanged. AvatarSex accepts boolean tokens and retains the accepted text. Permission queries reflect configured viewer values; atmospheric shaders default enabled.',
            { support: 'enforced', coveredForms: forms, commandForms }),
        }, tests: withTests('packages/vitest/test/rlv-debug.test.ts'),
      }
    }),
    {
      id: 'getdebug_aspectratio', forms: ['@getdebug_aspectratio=<channel>'], comparison: 'confirmed difference',
      wikiComparison: 'RLVa returns its scaled viewport width divided by height, formatted with three decimal places. The fixture supplies the ratio, default 16/9. Kokua does not whitelist AspectRatio and returns an empty debug query reply.',
      profiles: {
        rlv: kokua(['RRInterface::getDebugSetting', 'RRInterface::RRInterface'], 'AspectRatio is absent from the allowed settings. The generic debug query handler returns an empty reply.'),
        rlva: firestorm('rlvextensions.cpp', ['RlvExtGetSet::onGetPseudoDebug'], 'Read-only viewport ratio formatted to three decimal places.',
          { support: 'enforced', coveredForms: ['@getdebug_aspectratio=<channel>'], commandForms: replyForms('getdebug_aspectratio') }),
      }, tests: withTests('packages/vitest/test/rlv-debug.test.ts'),
    },
    {
      id: 'version', forms: ['@version=<channel>', '@versionnew=<channel>', '@versionnum=<channel>', '@versionnum:impl=<channel>', '@<version-query>,<version-query>,...'],
      comparison: 'version/setting dependent',
      wikiComparison: 'Wiki specifies ordered comma-separated commands, partial failure and case-insensitive, spacing-sensitive names. Both profiles accept decimal channel prefixes and skip empty tokens. RLVa rejects missing fields and unknown parameter kinds; Kokua permits empty fields and handles named version queries first. RLVa adds its implementation tag and impl option; Kokua ignores the versionnum option.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand', 'RRInterface::getVersion', 'RRInterface::getVersion2', 'RR_VERSION_NUM'],
          'versionnum returns 2093500 with any option; legacy/new strings use fixture viewer suffix 26.4.0.',
          { commandForms: replyForms('version', 'versionnew', 'versionnum'), support: 'enforced',
            coveredForms: ['@version[:<option>]=<nonzero-signed-channel>', '@versionnew[:<option>]=<nonzero-signed-channel>', '@versionnum[:<option>]=<nonzero-signed-channel>', 'Ordered version-query batches with per-token diagnostics and parameter classification'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::processReplyCommand'],
          'Firestorm RLVa 2.4.2 with default settings returns RLVa-tagged strings, API 3040300, :impl 2040213, unknown numeric option empty. String queries ignore options. Compatibility overrides are not implemented.',
          { commandForms: replyForms('version', 'versionnew', 'versionnum'), support: 'enforced',
            coveredForms: ['@version[:<option>]=<positive-channel>', '@versionnew[:<option>]=<positive-channel>', '@versionnum[:<option>]=<positive-channel>', 'Ordered version-query batches with per-token diagnostics and parameter classification'] }),
      },
      tests: withTests('packages/vitest/test/rlv-version.test.ts', 'packages/vitest/test/rlv-batch.test.ts'),
    },
    {
      id: 'channel-policy', forms: ['<query>=<signed-channel>'], comparison: 'confirmed difference',
      wikiComparison: 'Wiki allows nonzero channels and describes 255 characters on negative channels. Kokua truncates negative replies to 254 bytes; RLVa rejects negative object-query channels.',
      profiles: {
        rlv: kokua(['RRInterface::answerOnChat'],
          'Object queries reject zero. Positive replies use avatar-origin shout across regions within 100 m and take a raw 1023-byte prefix. Negative replies use avatar-origin dialog chat within 20 m across regions and take a raw 254-byte prefix. Partial UTF-8 becomes U+FFFD in VM strings. DEBUG_CHANNEL replies use the positive-channel shout path.',
          { support: 'enforced', coveredForms: ['Signed nonzero version-query channels', 'sendViewerReply: single-message payload truncation and avatar-origin routing'] }),
        rlva: firestorm('rlvcommon.cpp', ['RlvUtil::isValidReplyChannel', 'RlvUtil::sendChatReply'],
          'Object queries require positive signed channels excluding DEBUG_CHANNEL. Replies use the current avatar global position, reach listeners within 100 m across regions, and truncate once to 1023 UTF-8 bytes without cutting a character. Valid empty query results still deliver one message. Console loopback and redirected-chat splitting are outside the covered forms.',
          { support: 'enforced', coveredForms: ['Positive version-query channels except DEBUG_CHANNEL', 'sendViewerReply: single-message payload truncation and avatar-origin routing'] }),
      },
      tests: withTests('packages/vitest/test/rlv-channels.test.ts', 'packages/vitest/test/rlv-relay.test.ts'),
    },
    {
      id: 'add-remove-clear', forms: ['@<behaviour>[:<option>]=n|add', '@<behaviour>[:<option>]=y|rem', '@clear', '@clear=', '@clear=<filter>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles share prim-scoped rules, aliases, duplicate suppression and substring clear. Kokua retains unknown names and options; RLVa validates forms. Script reset, state change and removal preserve rules. Missing prims lose their rules during viewer garbage collection.',
      profiles: {
        rlv: kokua(['RRInterface::isAllowed', 'RRInterface::add', 'RRInterface::remove', 'RRInterface::clear', 'RRInterface::garbageCollector'],
          'Public chat restrictions are enforced by explicit avatar actions. Teleport restrictions constrain forced location and explicit user travel. Detach actions have a separate contract. Seating restrictions are enforced by explicit user actions. Other wire rules remain inspectable with unsupported effects. Time-based maintenance collects missing prims with a default initial delay and interval of 10 seconds. Additional wait and interval fixture settings are supported.',
          { support: 'state-only', coveredForms: ['No-option detach/sendchat/sit/unsit/tploc/tplm with n/add and y/rem', 'Unknown wire rule storage with unsupported effects', 'Bare, empty and substring-filtered clear by emitter UUID', 'LSL relay release clears its own issuer while retaining unrelated rules', 'Immutable restriction snapshots and script-independent lifecycle'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::processCommand', 'RlvHandler::processClearCommand', 'RlvHandler::onGC'],
          'Public chat restrictions are enforced by explicit avatar actions. Teleport restrictions constrain forced location and explicit user travel. Detach actions have a separate contract. Seating restrictions are enforced by explicit user actions. Invalid options and unknown names are not stored. Other command families and valid option forms remain unsupported. Collection checks every 30 seconds from the first restriction. Known missing prims expire on the next pass; never-resolved prims expire after more than 20 misses. Completed detach clears known attachment issuers immediately. Distance and region changes alone do not imply object-list removal.',
          { support: 'state-only', coveredForms: ['No-option detach/sendchat/sit/unsit/tploc/tplm with n/add and y/rem', 'Bare, empty and substring-filtered clear by emitter UUID', 'LSL relay release clears its own issuer while retaining unrelated rules', 'Immutable restriction snapshots and script-independent lifecycle'] }),
      },
      tests: withTests('packages/vitest/test/rlv-restrictions.test.ts', 'packages/vitest/test/rlv-relay.test.ts'),
    },
    {
      id: 'acceptpermission', forms: ['@acceptpermission=n|add|y|rem'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles automatically grant complete covered requests under no-option activation. Kokua permits animation while sitting and owned attachment requests even from worn objects; RLVa covers controls and owned non-attachment attach requests, but not animation. UUID options do not establish exceptions.',
      profiles: {
        rlv: kokua(['process_script_question', 'RRInterface::contains'],
          'Any active no-option issuer enables automatic replies for requests to that avatar from any object. Covered bits are TAKE_CONTROLS, TRIGGER_ANIMATION and ATTACH, with no other bits allowed in the batch. Animation requires the avatar to be sitting, including ground sitting or on another object. ATTACH requires an owned object, including an already worn object. Other requests remain pending for the test. Options and secure forms have unsupported effects. RestrainedLoveAutoTempAttach overrides and simulator implicit permissions are outside this contract.',
          { file: 'llviewermessage.cpp', support: 'enforced', commandForms: addNone('acceptpermission'),
            coveredForms: ['No-option add/remove aliases and issuer-scoped clear', 'Whole-request auto-grant, ownership and sitting checks, answered request records and run_time_permissions'] }),
        rlva: firestorm('llviewermessage.cpp', ['process_script_question', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'Any active no-option issuer enables automatic replies for requests to that avatar from resolved objects. TAKE_CONTROLS is covered for any owner, including worn objects. ATTACH is covered only for owned objects that are not attachments. Animation is not covered, even while sitting. Any other bit leaves the entire request pending for the test. Options and secure forms have unsupported effects. Experience, muted-object, permission-filter and simulator implicit-permission paths are outside this contract.',
          { support: 'enforced', commandForms: addNone('acceptpermission'),
            coveredForms: ['No-option add/remove aliases and issuer-scoped clear', 'Whole-request auto-grant, ownership and attachment checks, answered request records and run_time_permissions'] }),
      },
      tests: withTests('packages/vitest/test/rlv-acceptpermission.test.ts'),
    },
    {
      id: 'sendchat', forms: ['@sendchat=n|add|y|rem'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles replace restricted speech with ellipsis, allow OOC and short slash gestures, filter quoted emotes and truncate emotes. Kokua uses byte limits, accepts colon poses and strips text preceding an embedded /me; RLVa uses character limits and additionally filters question marks.',
      profiles: {
        rlv: kokua(['RRInterface::crunchEmote'],
          'With default OOC enabled, public avatar say replaces ordinary text with ... and permits ((OOC)), slash gestures up to seven bytes and safe emotes up to twenty bytes or the first period. Colon poses are emotes; text before embedded /me is discarded. DEBUG_CHANNEL is blocked. Gesture expansion and alternate settings are outside this action. The chat-redirection contract extends emote filtering and redirect ordering.',
          { commandForms: addNone('sendchat'), support: 'enforced', coveredForms: ['No-option sendchat add/remove and clear', 'Public avatar say filtering with original and delivered text in action records', 'DEBUG_CHANNEL denial; other private channels and simulator chat remain independent'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::filterChat', 'RlvUtil::isEmote'],
          'With default OOC and ellipsis enabled, public avatar say replaces ordinary text with ... and permits ((OOC)), slash gestures up to seven characters and safe /me emotes up to twenty characters, shortened using the byte offset of the first period when below twenty. Question marks are forbidden in emotes. DEBUG_CHANNEL is blocked. Gesture expansion and alternate settings are outside this action. The chat-redirection contract extends emote filtering and redirect ordering.',
          { commandForms: addNone('sendchat'), support: 'enforced', coveredForms: ['No-option sendchat add/remove and clear', 'Public avatar say filtering with original and delivered text in action records', 'DEBUG_CHANNEL denial; other private channels and simulator chat remain independent'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sendchat.test.ts'),
    },
    {
      id: 'chat-redirection', forms: ['@emote=n|add|y|rem', '@redirchat:<channel>=n|add|y|rem', '@rediremote:<channel>=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles redirect avatar chat to each target instead of channel 0 and check sendchannel rules per target. Kokua redirects OOC and gestures; RLVa leaves OOC and short gestures public. Kokua preserves transformed volume; RLVa redirects with shout volume. emote removes safe-emote length limits without permitting forbidden punctuation.',
      profiles: {
        rlv: kokua(['send_chat_from_viewer', 'LLFloaterIMNearbyChat::sendChat', 'RRInterface::crunchEmote'],
          'emote disables safe-emote truncation but retains punctuation filtering. With default OOC redirection enabled, redirchat redirects speech, OOC and gestures; rediremote selects /me-space and /me-apostrophe-s prefixes. sendchat filters before rediremote unless redirchat is present. With redirchat, unredirected emotes are punctuation-checked without truncation. Nonempty redirect options activate suppression even if their decimal prefix is not a usable positive channel; only channels 1 through 2147483646 receive messages. Each issuer sends its own copy, respecting sendchannel and sendchannel_except. Redirects retain transformed whisper/say/shout volume and never reach public avatar chat. Payload limits, gesture expansion and alternate OOC settings are outside this contract.',
          { file: 'llfloaterimnearbychat.cpp', support: 'enforced',
            commandForms: [...addNone('emote'), ...addAny('redirchat', 'rediremote')],
            coveredForms: ['No-option emote extension with sendchat', 'Per-issuer redirect channels, add/remove aliases and substring clear', 'Multi-target chat delivery, channel denials and immutable per-target records', 'sendchat ordering, OOC and gesture redirects, emote classification and transformed volume'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::filterChat', 'RlvHandler::redirectChatOrEmote', 'RlvHandler::processAddRemCommand', 'RlvUtil::sendChatReply'],
          'emote disables safe-emote truncation but retains punctuation filtering. Redirection precedes sendchat filtering. redirchat redirects speech that filterChat would suppress, leaving OOC and short slash gestures public. rediremote selects /me-space and /me-apostrophe prefixes with more than four bytes. Positive decimal-prefix channels below DEBUG_CHANNEL are accepted. Each issuer sends its own copy, checked against sendchannel and sendchannel_except, as shout with a complete-UTF-8 1023-byte limit under default unsplit redirection. Public chat is suppressed even when all targets are denied. DEBUG_CHANNEL is denied for the matching redirect family. Gesture expansion and alternate settings are outside this contract.',
          { support: 'enforced', commandForms: [...addNone('emote'), ...addAny('redirchat', 'rediremote')],
            coveredForms: ['No-option emote extension with sendchat', 'Per-issuer redirect channels, add/remove aliases and substring clear', 'Multi-target shout delivery, channel denials and immutable per-target records', 'OOC and gesture exemptions, emote classification, DEBUG_CHANNEL denial and payload truncation'] }),
      },
      tests: withTests('packages/vitest/test/rlv-redirchat.test.ts'),
    },
    {
      id: 'sendgesture', forms: ['@sendgesture=n|add|y|rem'], comparison: 'shared',
      wikiComparison: 'Both profiles block gesture playback under the no-option restriction, before any gesture chat is sent. Allowed gesture chat follows avatar chat restrictions. Option, force and query forms are unsupported.',
      profiles: {
        rlv: kokua(['LLGestureMgr::playGesture', 'LLGestureMgr::runStep', 'RRInterface::contains'],
          'sendgesture denies playback before any steps run. Allowed prepared chat steps use the avatar chat pipeline at normal volume, including sendchat, volume, redirection and channel restrictions. Gesture IDs identify fixture actions; asset loading, trigger expansion, animation, sound and timed steps are external.',
          { file: 'llgesturemgr.cpp', support: 'enforced', commandForms: addNone('sendgesture'),
            coveredForms: ['Issuer-scoped no-option add/remove aliases and clear', 'Prepared gesture playback outcome and chat-step records'] }),
        rlva: firestorm('llgesturemgr.cpp', ['LLGestureMgr::playGesture', 'LLGestureMgr::runStep', 'RlvActions::canPlayGestures', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'sendgesture denies playback before any steps run. Allowed prepared chat steps use the avatar chat pipeline at normal volume, including sendchat, volume, redirection and channel restrictions. Gesture IDs identify fixture actions; asset loading, trigger expansion, animation, sound and timed steps are external.',
          { support: 'enforced', commandForms: addNone('sendgesture'),
            coveredForms: ['Issuer-scoped no-option add/remove aliases and clear', 'Prepared gesture playback outcome and chat-step records', 'getcommand add-form discovery'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sendgesture.test.ts'),
    },
    {
      id: 'chat-volume', forms: ['@chatshout=n|add|y|rem', '@chatwhisper=n|add|y|rem', '@chatnormal=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles transform public avatar chat volume. chatshout converts shout to say, chatwhisper converts whisper to say, and chatnormal converts say and shout to whisper. Combined chatwhisper and chatnormal leave a requested whisper as whisper in Kokua and say in RLVa. Private channels bypass volume restrictions.',
      profiles: {
        rlv: kokua(['LLChatBar::sendChatFromViewer', 'RRInterface::contains'],
          'Avatar chat defaults to say. Public volume transforms sequentially: restricted whisper becomes say, restricted shout becomes say, then chatnormal converts say or shout to whisper. Requested and delivered volumes are recorded separately. Private channels bypass these transformations; simulator chat and automatic replies remain independent. Payload limits, gesture expansion and optional prevention of unrestricted shouts are outside this fixture.',
          { file: 'llchatbar.cpp', support: 'enforced', commandForms: addNone('chatshout', 'chatwhisper', 'chatnormal'),
            coveredForms: ['No-option volume restrictions with add/remove aliases and issuer-scoped clear', 'Public whisper/say/shout volume transformation and immutable action records', 'Delivered volume selects 10/20/100 m script and avatar hearing ranges across regions'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::checkChatVolume', 'FSNearbyChat::sendChatFromViewer', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'Avatar chat defaults to say. Public say or shout becomes whisper under chatnormal; otherwise restricted shout becomes say, otherwise restricted whisper becomes say. Only one transformation applies. Requested and delivered volumes are recorded separately. Delivered whisper/say/shout reaches scripts and avatars within 10/20/100 m across regions. Private channels bypass these transformations; simulator chat and automatic replies remain independent. Payload limits and gesture expansion are outside this fixture.',
          { support: 'enforced', commandForms: addNone('chatshout', 'chatwhisper', 'chatnormal'),
            coveredForms: ['No-option volume restrictions with add/remove aliases and issuer-scoped clear', 'Public whisper/say/shout volume transformation and immutable action records', 'Delivered volume selects 10/20/100 m script and avatar hearing ranges across regions'] }),
      },
      tests: withTests('packages/vitest/test/rlv-chatvolume.test.ts'),
    },
    {
      id: 'received-chat',
      forms: ['@recvchat[:<uuid>]=n|add|y|rem', '@recvemote[:<uuid>]=n|add|y|rem', '@recvchat_sec[:<uuid>]=n|add|y|rem', '@recvemote_sec[:<uuid>]=n|add|y|rem', '@recvchatfrom:<uuid>=n|add|y|rem', '@recvemotefrom:<uuid>=n|add|y|rem', '@recvchatfrom_sec:<uuid>=n|add|y|rem', '@recvemotefrom_sec:<uuid>=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Global receive restrictions have speaker UUID exceptions; targeted from rules deny the named speaker independently of those exceptions. Ordinary exceptions are shared, secure and permissive restrictions require each restricting issuer to grant an exception. Both profiles use ellipses by default. Kokua also matches object owners against targeted rules, filters self chat, and shortens emotes under recvchat. RLVa exempts self chat and leaves emotes unchanged under recvchat.',
      profiles: {
        rlv: kokua(['RRInterface::containsWithoutException', 'RRInterface::crunchEmote', 'RRInterface::contains'],
          'Per-avatar frozen receivedChatLog snapshots record delivered object and avatar local chat with copied speaker identity and displayed text. recvchat crunches speech and shortens emotes to twenty UTF-8 bytes or the first period; recvemote replaces the suffix starting at any /me with /me ... . Targeted rules match speaker or object owner UUID. Owned attachments and direct region messages bypass filtering; ordinary owner chat from unattached objects is filtered. Owner commands are consumed. Secure global exceptions and permissive issuer scope are enforced. Secure from aliases are unsupported. Default OOC and ellipsis settings are fixed; alternate settings, emote extensions and object-to-avatar name impersonation are outside this fixture.',
          { commandForms: [...addAny('recvchat', 'recvchat_sec', 'recvemote', 'recvemote_sec', 'recvchatfrom', 'recvemotefrom'), ...addUnsupported('recvchatfrom_sec', 'recvemotefrom_sec')],
            support: 'enforced', coveredForms: ['Global receive chat/emote add/remove, UUID exceptions, secure aliases and permissive issuer scope', 'Targeted recvchatfrom/recvemotefrom speaker and object-owner denials', 'Object whisper/say/shout, owner chat and direct region chat; avatar local say', 'Immutable per-avatar received-chat snapshots; simulator listens and send-action records remain independent'] }),
        rlva: firestorm('llviewermessage.cpp', ['process_chat_from_simulator', 'RlvHandler::filterChat', 'RlvHandler::isException', 'RlvBehaviourGenericHandler::onCommand'],
          'Per-avatar frozen receivedChatLog snapshots record delivered object and avatar local chat with copied speaker identity and displayed text. recvchat filters non-emote speech while preserving OOC and short slash gestures; recvemote replaces leading emotes with /me ... . Targeted rules match speaker UUID only, and support secure aliases. Self chat, owned attachments, owner chat and direct region messages bypass filtering. Owner commands are consumed. Secure global exceptions and permissive issuer scope are enforced. Default OOC and ellipsis settings are fixed; alternate settings and object-to-avatar name impersonation are outside this fixture.',
          { commandForms: addAny('recvchat', 'recvchat_sec', 'recvemote', 'recvemote_sec', 'recvchatfrom', 'recvchatfrom_sec', 'recvemotefrom', 'recvemotefrom_sec'),
            support: 'enforced', coveredForms: ['Global receive chat/emote add/remove, UUID exceptions, secure aliases and permissive issuer scope', 'Targeted recvchatfrom/recvemotefrom speaker denials and secure aliases', 'Object whisper/say/shout, owner chat and direct region chat; avatar local say', 'Immutable per-avatar received-chat snapshots; simulator listens and send-action records remain independent'] }),
      },
      tests: withTests('packages/vitest/test/rlv-recvchat.test.ts'),
    },
    {
      id: 'received-im',
      forms: ['@recvim[:<uuid>]=n|add|y|rem', '@recvim_sec[:<uuid>]=n|add|y|rem', '@recvimfrom:<uuid>=n|add|y|rem', '@recvimfrom_sec:<uuid>=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Global recvim restrictions accept sender UUID exceptions; recvimfrom independently denies a sender. Secure global restrictions and permissive=n require issuer-scoped exceptions. Kokua replaces restricted avatar IM text with ...; Firestorm displays its default blocked-message notice. Scripted object IMs bypass these restrictions. Firestorm supports secure targeted aliases; Kokua does not.',
      profiles: {
        rlv: kokua(['RRInterface::containsWithoutException', 'KokuaRLVExtras::cannotRecvIM', 'LLIMProcessing::processNewMessage'],
          'Frozen receivedIMLog snapshots contain sender identity and displayed text. Online one-to-one avatar IMs delivered through World.sendAvatarIM become ... under recvim or recvimfrom. Ordinary UUID exceptions may come from any issuer; secure global restrictions and permissive=n require each restricting issuer to grant its own exception. Targeted denials override global exceptions. Scripted object IMs delivered through llInstantMessage bypass these filters. Secure targeted aliases, distance options, group IMs, offline delivery, privileged senders, automatic replies, custom viewer strings, name/location censoring and mute settings are outside this contract.',
          { commandForms: [...addAny('recvim', 'recvim_sec', 'recvimfrom'), ...addUnsupported('recvimfrom_sec')],
            support: 'enforced', coveredForms: ['Online one-to-one avatar IMs with profile-specific replacement text', 'Global and secure recvim, sender UUID exceptions, permissive issuer scope', 'Targeted recvimfrom UUID denials; add/remove aliases and clear', 'Scripted object IM delivery; immutable per-avatar received IM snapshots'] }),
        rlva: firestorm('llimprocessing.cpp', ['LLIMProcessing::processNewMessage', 'RlvActions::canReceiveIM', 'RlvHandler::isException', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'Frozen receivedIMLog snapshots contain sender identity and displayed text. Online one-to-one avatar IMs delivered through World.sendAvatarIM display *** IM blocked by your viewer under recvim or recvimfrom. Ordinary UUID exceptions may come from any issuer; secure global restrictions and permissive=n require each restricting issuer to grant its own exception. Targeted denials override global exceptions. Secure targeted aliases require every secure issuer to list the sender; permissive=n extends that check to every targeted issuer. Scripted object IMs delivered through llInstantMessage bypass these filters. Distance options, group IMs, offline delivery, privileged senders, automatic replies, custom viewer strings, name/location censoring and mute settings are outside this contract.',
          { commandForms: addAny('recvim', 'recvim_sec', 'recvimfrom', 'recvimfrom_sec'),
            support: 'enforced', coveredForms: ['Online one-to-one avatar IMs with profile-specific replacement text', 'Global and secure recvim, sender UUID exceptions, permissive issuer scope', 'Targeted recvimfrom UUID denials and secure aliases; add/remove aliases and clear', 'Scripted object IM delivery; immutable per-avatar received IM snapshots'] }),
      },
      tests: withTests('packages/vitest/test/rlv-recvim.test.ts'),
    },
    {
      id: 'sent-im',
      forms: ['@sendim[:<uuid>]=n|add|y|rem', '@sendim_sec[:<uuid>]=n|add|y|rem', '@sendimto:<uuid>=n|add|y|rem', '@sendimto_sec:<uuid>=n|add|y|rem', '@startim[:<uuid>]=n|add|y|rem', '@startim_sec[:<uuid>]=n|add|y|rem', '@startimto:<uuid>=n|add|y|rem', '@startimto_sec:<uuid>=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Global sendim and startim accept recipient UUID exceptions. Secure global rules and permissive=n require issuer-scoped grants. Targeted sendimto and startimto independently deny recipients. Firestorm also supports secure targeted aliases; Kokua does not. Start locks prevent new conversations; send locks replace outgoing text with the default blocked notice, which still reaches recipient receive filtering.',
      profiles: {
        rlv: kokua(['RRInterface::containsWithoutException', 'KokuaRLVExtras::cannotSendIM', 'LLFloaterIMSession::sendMsg', 'LLIMMgr::addSession'],
          'World.attemptAvatarIM and fixture.sendIM return frozen AvatarIMAction outcomes; avatarIMLog exposes immutable snapshots. Online one-to-one conversations open on outgoing or incoming avatar IMs. Start locks block opening a new conversation; existing conversations can continue. Send locks replace text with *** IM blocked by sender\'s viewer and report blocked with deliveredMessage. Recipient recvim filtering follows sender filtering. Ordinary exceptions may come from any issuer; secure global locks and permissive=n require each restricting issuer to grant an exception. Targeted UUID denials override grants. Secure targeted aliases, distance options, group/offline IMs, closing sessions, long-message truncation/splitting, automatic replies and configurable strings are outside this contract.',
          { commandForms: [...addAny('sendim', 'sendim_sec', 'sendimto'), ...addUnsupported('sendimto_sec'), ...addAny('startim', 'startim_sec', 'startimto'), ...addUnsupported('startimto_sec')],
            support: 'enforced', coveredForms: ['Global sendim/startim with UUID exceptions and secure issuer scope', 'Targeted sendimto/startimto UUID denials; add/remove aliases and clear', 'New and existing online one-to-one sessions; incoming conversations', 'Frozen action outcomes with deciding restrictions; recipient received-IM delivery'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canSendIM', 'RlvActions::canStartIM', 'RlvHandler::isException', 'FSFloaterIM::sendMsg', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'World.attemptAvatarIM and fixture.sendIM return frozen AvatarIMAction outcomes; avatarIMLog exposes immutable snapshots. Online one-to-one conversations open on outgoing or incoming avatar IMs. Start locks block opening a new conversation; existing conversations can continue. Send locks replace text with *** IM blocked by sender\'s viewer and report blocked with deliveredMessage. Recipient recvim filtering follows sender filtering. Ordinary exceptions may come from any issuer; secure global locks and permissive=n require each restricting issuer to grant an exception. Targeted UUID denials override grants. Secure targeted aliases require every secure issuer to list the recipient; permissive=n extends this check to every targeted issuer. Distance options, group/offline IMs, closing sessions, long-message truncation/splitting, automatic replies and configurable strings are outside this contract.',
          { commandForms: addAny('sendim', 'sendim_sec', 'sendimto', 'sendimto_sec', 'startim', 'startim_sec', 'startimto', 'startimto_sec'),
            support: 'enforced', coveredForms: ['Global sendim/startim with UUID exceptions and secure issuer scope', 'Targeted sendimto/startimto UUID denials and secure aliases; add/remove aliases and clear', 'New and existing online one-to-one sessions; incoming conversations', 'Frozen action outcomes with deciding restrictions; recipient received-IM delivery'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sendim.test.ts'),
    },
    {
      id: 'sendchannel_except', forms: ['@sendchannel_except[:<channel>]=n|add|y|rem', '@sendchannel_except_sec[:<channel>]=n|add|y|rem'], comparison: 'confirmed difference',
      wikiComparison: 'This is a channel exclusion list, independent of sendchannel grants. Kokua directly denies each literal outgoing channel listed; RLVa requires the no-option switch and accepts positive numeric option prefixes. Its secure form requires each secure issuer to list the channel; permissive=n extends this to every activating issuer. Kokua has no secure form. Channel zero bypasses this family.',
      profiles: {
        rlv: kokua(['RRInterface::contains', 'RRInterface::add', 'RRInterface::remove'],
          'A sendchannel_except:<channel> rule denies that literal decimal channel regardless of sendchannel exceptions or issuer. The no-option rule has no action effect. The secure form is unsupported. Public chat and automatic replies are unaffected.',
          { commandForms: addAny('sendchannel_except'), support: 'enforced',
            coveredForms: ['Literal signed integer channel exclusions', 'No-option inert rule, add/remove and clear', 'Channel exclusions override ordinary and secure sendchannel grants'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvBehaviourSendChannelHandler::onCommand', 'RlvHandler::isException', 'RlvHandler::isPermissive', 'RlvActions::canSendChannel'],
          'A no-option sendchannel_except restriction activates the exclusion list. Listed positive numeric channels are denied independently of sendchannel grants and issuer. Removing the last no-option switch deactivates the list. The secure form requires a channel entry from each secure issuer; permissive=n requires one from every activating issuer. Public chat and automatic replies are unaffected.',
          { commandForms: addAny('sendchannel_except', 'sendchannel_except_sec'), support: 'enforced',
            coveredForms: ['Positive signed 32-bit decimal-prefix channel exclusions', 'No-option activation switch, add/remove and clear', 'Secure alias and permissive issuer scope', 'Channel exclusions override ordinary and secure sendchannel grants'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sendchat.test.ts'),
    },
    {
      id: 'sendchannel', forms: ['@sendchannel[:<channel>]=n|add|y|rem', '@sendchannel_sec[:<channel>]=n|add|y|rem', '@permissive=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles share ordinary cross-prim exceptions, issuer-scoped secure exceptions and permissive=n narrowing all sendchannel exceptions to their own issuers. RLVa parses positive decimal option prefixes; Kokua matches literal decimal channel text.',
      profiles: {
        rlv: kokua(['RRInterface::containsWithoutException', 'RRInterface::contains', 'RRInterface::isAllowed'],
          'Ordinary restrictions accept an exception from any prim. Every secure issuer needs an ordinary or secure exception on that same prim. With permissive=n every restricting issuer needs its own exception. Options match the literal decimal outgoing channel, negative channels included. Other permissive command families remain unsupported.',
          { commandForms: [...addAny('sendchannel', 'sendchannel_sec'), ...addNone('permissive')], support: 'enforced',
            coveredForms: ['Private-channel avatar chat via sendAvatarChat, negative channels included', 'No-option sendchannel/sendchannel_sec blocks and literal channel exceptions', 'No-option permissive scoped to sendchannel', 'Channel zero bypasses sendchannel; denied attempts are logged without delivery'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::isException', 'RlvHandler::isPermissive', 'RlvBehaviourSendChannelHandler::onCommand', 'RlvActions::canSendChannel'],
          'Ordinary restrictions accept an exception from any prim. Every secure issuer needs its own exception; with permissive=n every restricting issuer does. Exceptions accept positive signed 32-bit decimal prefixes; zero, negative and invalid options are rejected, so a no-option block also closes every negative channel. Ordinary and secure option forms grant the same channel exception. Other permissive command families remain unsupported.',
          { commandForms: [...addAny('sendchannel', 'sendchannel_sec'), ...addNone('permissive')], support: 'enforced',
            coveredForms: ['Private-channel avatar chat via sendAvatarChat, negative channels included', 'No-option sendchannel/sendchannel_sec blocks and numeric channel exceptions', 'No-option permissive scoped to sendchannel', 'Channel zero bypasses sendchannel; denied attempts are logged without delivery'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sendchannel.test.ts'),
    },
    {
      id: 'status', forms: ['@getstatus[:<filter>[;<separator>]]=<channel>', '@getstatusall[:<filter>[;<separator>]]=<channel>'],
      comparison: 'confirmed difference', wikiComparison: 'Both profiles return canonical rule text with a leading separator for every match and an empty reply for no matches. Rules retain insertion order within each prim; getstatusall visits emitter UUIDs in ascending order and preserves cross-prim duplicates. Extra semicolons differ between profiles.',
      profiles: {
        rlv: kokua(['RRInterface::getStatus'], 'First semicolon separates the substring filter from the entire remaining separator string; empty separator defaults to slash. Queries include only stored rules, including options and unsupported wire rules, without enforcing their effects.',
          { commandForms: replyForms('getstatus', 'getstatusall'), support: 'enforced',
            coveredForms: ['Caller-prim getstatus and avatar-wide getstatusall on valid reply channels', 'Canonical rule substring filters, default and custom separators, empty replies', 'Per-prim insertion order and ascending emitter UUID order with duplicates retained'] }),
        rlva: firestorm('rlvhandler.cpp', ['rlvParseGetStatusOption', 'RlvHandler::processReplyCommand'], 'First two semicolon-delimited fields set substring filter and separator; later fields are ignored; empty separator defaults to slash. Queries include only stored rules and do not extend restriction support.',
          { commandForms: replyForms('getstatus', 'getstatusall'), support: 'enforced',
            coveredForms: ['Caller-prim getstatus and avatar-wide getstatusall on valid reply channels', 'Canonical rule substring filters, default and custom separators, empty replies', 'Per-prim insertion order and ascending emitter UUID order with duplicates retained'] }),
      },
      tests: withTests('packages/vitest/test/rlv-status.test.ts', 'packages/vitest/test/rlv-relay.test.ts'),
    },
    {
      id: 'getinv', forms: ['@getinv[:<path>]=<channel>'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles list nonempty non-hidden direct folder names, preserve inventory order and duplicates, omit items, and return empty messages for absent roots, empty folders and unknown paths. Comma names pass through as wire text, as the wiki warns. Both use case-insensitive partial lookup with exact-name priority and skip empty path segments. Kokua excludes hidden paths, selects the last exact duplicate, supports slash-bearing folder names using longest path spans, and strips pipe suffixes. RLVa permits exact hidden paths, selects the first exact duplicate, and excludes slash-bearing and folded folders from listings. Folded state depends on legacy naming and is an explicit fixture flag.',
      profiles: {
        rlv: kokua(['RRInterface::getInventoryList', 'RRInterface::getCategoryUnderRlvShare', 'match'],
          'Queries enumerate only the explicit avatar shared root and descendants. Kokua filters empty and dot-prefixed names. Longest matching path spans win; equal spans prefer later exact matches. Slash-only nonempty paths return empty results. Prim inventory stays separate; explicitly accepted folder offers can append fixture content.',
          { commandForms: replyForms('getinv'), support: 'enforced',
            coveredForms: ['Root and nested getinv on valid reply channels, including empty replies', 'Case-insensitive partial paths, exact-name priority, duplicate names, slash names and pipe suffixes', 'Per-avatar seeded inventory with stable IDs, parents, explicit shared root and immutable snapshots'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetInv', 'RlvInventory::getSharedFolder', 'RlvInventory::isFoldedFolder', 'RLV_FOLDER_INVALID_CHARS'],
          'Queries enumerate only the explicit avatar shared root and descendants. RLVa filters empty, hidden, slash-bearing and effectively folded names. Path segments choose the first exact match or first non-hidden partial match. Hidden exact paths remain queryable. Effective folded state is supplied per folder; naming inference and viewer setting overrides are outside the fixture.',
          { commandForms: replyForms('getinv'), support: 'enforced',
            coveredForms: ['Root and nested getinv on valid reply channels, including empty replies', 'Case-insensitive exact and partial paths, first exact duplicate, hidden exact paths and empty segments', 'Per-avatar seeded inventory with stable IDs, parents, explicit shared root, effective folded flags and immutable snapshots'] }),
      },
      tests: withTests('packages/vitest/test/rlv-getinv.test.ts'),
    },
    {
      id: 'inventory-offers', forms: ['Explicit accept or decline of captured llGiveInventoryList avatar offers'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles require an explicit fixture decision and shared-routing opt-in. Prefix matching is case-sensitive. Parents are reused by exact case-insensitive name; every leaf offer creates a distinct folder. Kokua notifies all supported folder decisions using the original offer name. RLVa notifies only #RLV/~ offers, reporting the final path after successful shared routing. No acceptance wears content.',
      profiles: {
        rlv: kokua(['LLInventoryModel::processBulkUpdateInventory', 'buildRLVPathAndMove'],
          'Accepted #RLV/~ folders route under an existing shared root unless forbidden. Nested paths skip empty segments without a depth limit. Missing roots and disallowed routing retain ordinary inventory. Accepted and declined notifications include the original folder name. Single-item and llGiveAgentInventory offers remain unsupported.',
          { file: 'llinventorymodel.cpp', support: 'enforced',
            coveredForms: ['Pending avatar folder offers, explicit accept/decline, recipient identity and one decision per offer', 'Shared or ordinary inventory, missing shared root, nested parents and duplicate leaves', 'Original-name offer notifications through notify channel and filter rules; transferred item metadata retained, including object definitions and modify permissions for subsequent queries and explicit wear'] }),
        rlva: firestorm('rlvinventory.cpp', ['RlvGiveToRLVOffer::createDestinationFolder', 'RlvGiveToRLVTaskOffer::onOfferCompleted'],
          'Accepted #RLV/~ folders create a missing shared root and route paths of up to four segments including #RLV. Deeper paths remain unrenamed at the initial destination without an acceptance notification. Disallowed routing sends accepted_in_inv; declines send declined with the original name. Other folder names do not send offer notifications. Single-item and llGiveAgentInventory offers remain unsupported.',
          { support: 'enforced',
            coveredForms: ['Pending avatar folder offers, explicit accept/decline, recipient identity and one decision per offer', 'Shared or ordinary inventory, missing-root creation, nested parents, duplicate leaves and path-depth outcomes', 'Final-path shared acceptance and original-name ordinary acceptance/decline notifications through notify transport; object definitions and modify permissions retained for later queries and explicit wear'] }),
      },
      tests: withTests('packages/vitest/test/rlv-offers.test.ts'),
    },
    {
      id: 'getoutfit', forms: ['@getoutfit[:<layer>]=<channel>'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles return clothing and bodypart occupancy in the reference layer order, including universal after physics. There is no reserved leading bit. Named layers return one bit. Kokua falls back to the full bitmap for an invalid layer; RLVa sends an empty failed-option reply. Seeded state is explicit, including shape, skin, hair and eyes; no bodyparts are fabricated. RLVa uses RlvHideLockedLayers=false; setting overrides are unsupported.',
      profiles: {
        rlv: kokua(['RRInterface::getOutfit', 'RRInterface::getOutfitLayerAsType'],
          'Reads worn wearable IDs, including unshared items and multiple items per layer. Unknown selectors return the full 17-bit bitmap. No force wear, removal, rendering, baking or automatic bodypart replacement is modeled.',
          { commandForms: replyForms('getoutfit'), support: 'enforced',
            coveredForms: ['Full and named-layer occupancy, empty layers, bodyparts, universal and invalid selectors', 'Per-avatar explicit wearable type and worn item IDs, with immediate fixture updates'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetOutfit', 'RlvSettings::getHideLockedLayers'],
          'Reads the same explicit wearable state with RlvHideLockedLayers=false. Invalid selectors return empty with failed-option. Lock-filter overrides, force wear and removal, rendering, baking and automatic bodypart replacement are unsupported.',
          { commandForms: replyForms('getoutfit'), support: 'enforced',
            coveredForms: ['Full and named-layer occupancy in reference order, including bodyparts and universal', 'Default locked-layer visibility and invalid-selector empty replies with failed-option'] }),
      },
      tests: withTests('packages/vitest/test/rlv-outfit.test.ts'),
    },
    ...[
      {
        id: 'getoutfitnames',
        contract: 'Lists each occupied clothing or bodypart layer once, including unshared wearables. Empty occupancy returns an empty reply.',
        coveredForms: ['Worn layer occupancy, duplicate items, bodyparts and immediate fixture updates', 'Wearable-type ordering, empty results and failed-option replies'],
        extraTests: [] as const,
      },
      {
        id: 'getaddoutfitnames',
        contract: 'Lists layers that permit replacement or addition. Global and named addoutfit locks deny a layer. A remoutfit or folder removal lock on a worn layer permits addition only: bodyparts and physics cannot add a second item, and other clothing requires fewer than 60 worn clothing items in total. Unlocked replacement remains available at capacity.',
        coveredForms: ['Global and named add locks, remove locks, bodypart and physics occupancy, clothing capacity and replacement', 'Wearable-type ordering, empty results and failed-option replies'],
        extraTests: ['packages/vitest/test/rlv-folderlocks.test.ts'] as const,
      },
      {
        id: 'getremoutfitnames',
        contract: 'Lists layers with at least one worn clothing item that can be force-removed. Bodyparts are excluded. Global and named remoutfit locks and folder removal locks from every issuer apply, including the querying issuer. Item and parent nostrip names are case sensitive, ascending through folded parents.',
        coveredForms: ['Global and named remove locks, every issuer, bodypart exclusion, multiple items and nostrip ancestry', 'Wearable-type ordering, empty results and failed-option replies'],
        extraTests: ['packages/vitest/test/rlv-folderlocks.test.ts'] as const,
      },
    ].map(({ id, contract, coveredForms, extraTests }): RlvCommandContract => ({
      id, forms: [`@${id}=<channel>`], comparison: 'confirmed difference',
      wikiComparison: 'RLVa returns comma-separated canonical layer names in wearable-type order: shape, skin, hair, eyes, shirt, pants, shoes, socks, jacket, gloves, undershirt, underpants, skirt, alpha, tattoo, physics, universal. Nonempty options return an empty failed-option reply. Kokua has no matching query handler.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand'], `No ${id} query handler; no reply is synthesized and the command remains inspectably unsupported.`),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetOutfitNames', 'RlvWearableLocks::canWear', 'RlvForceWear::isForceRemovable', 'LLWearableData::canAddWearable'],
          contract, { commandForms: cmdForms('reply', 'none', [id]), support: 'enforced', coveredForms }),
      },
      tests: withTests('packages/vitest/test/rlv-outfitnames.test.ts', ...extraTests),
    })),
    {
      id: 'getinvworn', forms: ['@getinvworn[:<path>]=<channel>'], comparison: 'confirmed difference',
      wikiComparison: 'Two digits describe direct and descendant wearable occupancy: 0 empty, 1 none worn, 2 some worn, 3 all worn. Clothing, bodyparts and mapped live attachments count together. Kokua preserves inventory order and ignores direct shared-root items; single no-mod named-point object folders use its 10/30 sentinel mapping. RLVa orders child folders by UUID, counts direct root items, and folds effective folders into their parents. Commas and slash-bearing child names remain unescaped. Item links count target occupancy; gestures and folder-link occupancy are outside this query contract.',
      profiles: {
        rlv: { ...kokua(['RRInterface::getInventoryList', 'RRInterface::getWornItems', 'RRInterface::findAttachmentPointFromName'],
          'Uses existing shared-path lookup and inventory child order. Hidden normal subtrees do not contribute, but no-mod named-point object children contribute directly to non-root parents and retain Kokua descendant scoring. Direct no-mod queries return 10 or 30. Missing paths and absent roots reply empty. Object type and modify permission are explicit; mapped objects also retain their existing identity.'),
          commandForms: replyForms('getinvworn'), support: 'enforced',
          coveredForms: ['Direct and recursive empty/none/some/all worn codes with mixed clothing and live attachments', 'Shared-root policy, hidden folders, no-mod sentinel aggregation, stable identities and wire names'] },
        rlva: { ...firestorm('rlvhandler.cpp', ['RlvHandler::onGetInvWorn', 'RlvWearableItemCollector', 'RlvForceWear::isWearingItem'],
          'Uses explicit effective folded flags and RLVaEnableSharedWear=true. A folded child with exactly one object contributes direct items to its parent, excluding clothing or bodyparts with nostrip in the item or folded ancestry through the first non-folded parent; other folded children and hidden normal subtrees do not contribute. Visible normal descendants contribute recursively. A directly selected folded folder becomes the collection root: its direct wearable items count normally, and its visible child folders retain their own scores. Missing paths reply empty with failed-option; absent roots reply empty. Item links count target occupancy. Automatic naming inference, setting overrides, gestures and folder-link occupancy are unsupported.'),
          commandForms: replyForms('getinvworn'), support: 'enforced',
          coveredForms: ['Direct and recursive worn codes, UUID child order, mixed live attachments and wearables', 'Explicit effective folding under the containing folder and direct folded-folder root queries'] },
      },
      tests: [...tests, 'packages/vitest/test/rlv-outfit.test.ts'],
    },
    {
      id: 'findfolder', forms: ['@findfolder:<criteria>=<channel>', '@findfolders:<criteria>[;<separator>]=<channel>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both search case-insensitive folder names with all nonempty && terms and preserve inventory traversal order without escaping commas. Kokua visits children before their parent, skips hidden and tilde-prefixed subtrees, and findfolder returns the first match. RLVa visits parents first, traverses hidden and tilde-prefixed folders without matching them, excludes slash names, and findfolder chooses the deepest match with first ties. Only Kokua accepts a custom findfolders separator.',
      profiles: {
        rlv: { ...kokua(['RRInterface::findCategoryUnderRlvShare', 'RRInterface::findCategoriesUnderRlvShare', 'RRInterface::reallyHandleCommand'],
          'Depth-first postorder matches may include the shared root as an empty path. findfolder with empty criteria returns the first eligible folder. findfolders with no option returns empty; otherwise the first two nonempty semicolon fields select criteria and separator. Hidden and dropped subtrees are skipped.'),
          commandForms: replyForms('findfolder', 'findfolders'), support: 'enforced',
          coveredForms: ['Single and multiple shared-folder searches, nested and duplicate names, empty results', 'All nonempty && terms, postorder traversal, first match and custom separators'] },
        rlva: { ...firestorm('rlvhandler.cpp', ['RlvHandler::onFindFolder', 'RlvInventory::findSharedFolders', 'RlvCriteriaCategoryCollector'],
          'Preorder search excludes the shared root from matches. findfolder returns the first match at the greatest slash depth. findfolders uses commas. Hidden, tilde-prefixed and slash-bearing names cannot match, but their children remain searchable. Empty options reply empty with failed-option; && alone matches nothing.'),
          commandForms: replyForms('findfolder', 'findfolders'), support: 'enforced',
          coveredForms: ['Single and multiple shared-folder searches, deepest selection and traversal order', 'All nonempty && terms, hidden and dropped descendants, empty replies and invalid empty options'] },
      },
      tests: [...tests, 'packages/vitest/test/rlv-findfolder.test.ts'],
    },
    {
      id: 'getpath', forms: ['@getpath[:<layer-or-attachment-point-or-object-uuid>]=<channel>', '@getpathnew[:<layer-or-attachment-point-or-object-uuid>]=<channel>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both query the containing shared path of a worn attachment by issuer, point or object UUID. Inventory UUIDs never select an attachment. getpath selects the first point result and getpathnew lists all, preserving live attachment order. Unshared items expose no path. Kokua retains empty positions for point attachments without shared items; RLVa omits them. Clothing and bodypart layer selectors list worn item folders in fixture worn-item order, skipping unshared items in both profiles. Duplicate paths remain. Kokua retains empty shared-root positions; RLVa omits leading empty positions and collapses folded containing folders.',
      profiles: {
        rlv: { ...kokua(['RRInterface::getFullPath', 'RRInterface::getItem', 'RRInterface::getItemAux', 'RRInterface::getOutfitLayerAsType'],
          'Uses explicit item-to-root mappings and current avatar attachment state. Point getpath stops at the first attachment, including an empty unshared slot; getpathnew retains those slots. Item identity is independent of repeated names. Layer queries read wornWearables order, skip unshared clothing and retain shared-root empty positions. getpath selects the first shared layer item; getpathnew lists every shared layer item without deduplication. Fixtures describe modifiable attachments; no-mod folder-name inference and inventory links are outside the covered forms.'),
          commandForms: replyForms('getpath', 'getpathnew'), support: 'enforced',
          coveredForms: ['Modifiable attachment issuer, point and object UUID queries with shared-root containment', 'Live attachment order and lifecycle, duplicate item names and empty results', 'All 17 clothing/bodypart layers, worn item order, duplicate folders, shared-root empty paths and live wear changes'] },
        rlva: { ...firestorm('rlvhandler.cpp', ['RlvHandler::onGetPath', 'RlvCommandOptionGetPath::getItemIDs (rlvhelper.cpp)', 'RlvInventory::getPath (rlvinventory.cpp)'],
          'Uses the same explicit mapping and live attachment order. Only shared inventory items contribute paths. An effectively folded containing folder contributes its parent path. Invalid selectors return empty with failed-option. Layer queries read wornWearables as current-outfit item order and skip unshared clothing. getpath selects the first shared item. getpathnew retains duplicates and inserts a comma only after a nonempty reply, omitting leading empty shared-root paths. Inventory links remain outside the fixture.'),
          commandForms: replyForms('getpath', 'getpathnew'), support: 'enforced',
          coveredForms: ['Attachment issuer, named point and owned object UUID queries with shared-root containment', 'Live attachment order and lifecycle, duplicate names, effective folded folders and empty results', 'All 17 clothing/bodypart layers, current-outfit item order, duplicate folders, folded and shared-root paths and live wear changes'] },
      },
      tests: [...tests, 'packages/vitest/test/rlv-findfolder.test.ts', 'packages/vitest/test/rlv-getpath-layers.test.ts'],
    },
    {
      id: 'forcewear', forms: ['@attach:<folder>=force', '@attachover:<folder>=force', '@attachoverorreplace:<folder>=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Shared direct attachment items use add or replace semantics. Both profiles honor the default + folder prefix. Kokua always adds unnamed items; RLVa shared wear replaces at their saved point and can be disabled. Direct clothing wear honors layer, folder and shared-wear locks. Item links expose target types and names while keeping their containing folder policies. Bodyparts replace their single slot. RLVa follows one eligible folder-link target level; Kokua leaves folder links unsupported. Recursive forms and folder option parsing have a separate contract.',
      profiles: {
        rlv: kokua(['RRInterface::forceAttach', 'RRInterface::findAttachmentPointFromName', 'RRInterface::findAttachmentPointFromParentName', 'RRInterface::canWear', 'RRInterface::canUnwear'],
          'Named items replace for attach and attachoverorreplace; attachover and + prefixed folders add. The rightmost recognized parenthesised point wins without trimming. Unnamed direct items always add at their saved point, default Right Hand. Single no-mod object children in point-named folders use the child folder point. Replace respects every occupant detach lock. Already-worn items retain identity. Fixture order determines sequential replacement; definitions and script state survive wear and detach. Direct clothing replaces the top item sequentially; add retains existing clothing. Bodyparts always replace their single slot subject to layer locks. Clothing links use the target folder for add checks; linked objects use the link folder. Worn IDs and attachment mappings retain target identity, while per-item results identify the selected link. Folder links, broken links and links to links remain unsupported.',
          { support: 'enforced', commandForms: forceAny('attach', 'attachover', 'attachoverorreplace'),
            coveredForms: ['Direct clothing, bodypart replacement, target identity for item links and existing layer/folder/shared-wear locks', 'Direct shared attachment definitions and existing mapped live attachments', 'Add/replace, named and saved points, + folders and single no-mod folded children', 'No-option and point locks, queued attachment lifecycle and per-item action outcomes; folder locks have a separate contract; recursive forms have a separate contract'] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvForceWear::forceFolder', 'RlvForceWear::addAttachment', 'RlvForceWear::updatePendingAttachments', 'RlvWearableItemCollector', 'RlvAttachPtLookup::getAttachPointIndex', 'RlvForceWear::addWearable', 'RlvForceWear::isStrippable'],
          'Attach and attachoverorreplace replace; attachover and + prefixed folders add. Named replace retains the last pending item per point; final pending requests follow inventory item UUID order. The last parenthesised item text is trimmed; legacy folder names provide fallback and take precedence for no-mod items. Explicit folded children with one object contribute attachments. Shared wear defaults on and accepts unnamed items at their saved point, default Right Hand; inventory.sharedWear=false skips them. Named replacement is blocked by any occupant detach lock. Unnamed replacement retains locked occupants and removes unlocked ones. Already-worn items retain identity. Direct clothing replaces strippable occupants for the first accepted item per layer and adds subsequent items. Bodyparts and physics replace a single slot. Item links use target identity, type and attachment-point naming, then the link folder point as fallback; add locks inspect the link folder. Removal locks include the actual target and every shared item link. Folder links are discovered throughout the selected subtree independently of ordinary item traversal, including hidden children and nonrecursive commands. One visible folder-link target level contributes direct and folded contents, excluding outfit categories, targets inside the selected subtree and further folder indirection. Broken links and links to links remain unsupported.',
          { support: 'enforced', commandForms: forceAny('attach', 'attachover', 'attachoverorreplace'),
            coveredForms: ['Direct clothing, bodypart replacement, target identity for item links and existing layer/folder/shared-wear locks', 'Direct shared attachment definitions and existing mapped live attachments', 'Add/replace, named and saved points, default shared-wear setting and its disabled value, + folders and single-object folded children', 'No-option and point locks, queued attachment lifecycle and per-item action outcomes; folder locks have a separate contract; recursive forms have a separate contract'] }),
      },
      tests: withTests('packages/vitest/test/rlv-forcewear.test.ts', 'packages/vitest/test/rlv-folderclothing.test.ts'),
    },
    {
      id: 'folderlocks',
      forms: ['attachthis', 'attachallthis', 'detachthis', 'detachallthis'].flatMap(name =>
        [`@${name}[:<path|point|layer>]=n|y|add|rem`, `@${name}_except:<path>=n|y|add|rem`]),
      comparison: 'confirmed difference',
      wikiComparison: 'Node and subtree folder locks constrain user clothing and mapped attachment actions and force wear/removal. Exceptions belong to their issuer. RLVa resolves no-option locks from the issuing root attachment and point/layer locks from worn items. Kokua no-option attach locks have no folder effect; no-option detach locks target the issuing attachment folder. Kokua point/layer locks inspect folder contents. Direct Kokua folder denials override exceptions at that folder; RLVa applies grants in insertion order.',
      profiles: {
        rlv: kokua(['RRInterface::isFolderLockedWithoutException', 'RRInterface::isFolderLockedWithoutExceptionAux', 'RRInterface::canAttachCategoryAux', 'RRInterface::canDetachCategoryAux'],
          'Path locks deny a node or subtree. An issuer-local exception below a subtree denial grants that subtree or node. Direct denials win at the target folder. No-option attach restrictions have no folder effect; no-option detach restrictions follow the issuing worn attachment. Point and layer restrictions inspect eligible items in the folder. Attach selectors compare the literal option with the canonical point name, so root does not alias avatar center for this family. Folder locks constrain user actions, force additions, removals and replacement occupants. Clothing replacement removes an eligible top item before checking the incoming folder lock; bodypart force wear checks layer locks rather than folder locks.',
          { support: 'enforced',
            commandForms: addAny('attachthis', 'attachallthis', 'detachthis', 'detachallthis', 'attachthis_except', 'attachallthis_except', 'detachthis_except', 'detachallthis_except'),
            coveredForms: ['Path node/subtree locks and issuer-local path exceptions', 'No-option detach, point and worn layer selectors', 'User inventory actions and force actions with replacement checks; item-link removal locks included; newly received-item exemptions excluded'] }),
        rlva: firestorm('rlvlocks.cpp', ['RlvHandler::onAddRemFolderLock', 'RlvHandler::onAddRemFolderLockException', 'RlvFolderLocks::getLockedFolders', 'RlvFolderLocks::isLockedFolder'],
          'Node and subtree locks resolve shared paths, issuing root attachments, worn attachment points and worn clothing layers. Exceptions require existing shared paths, never UUIDs, points, layers or empty options. Folder traversal applies grants before subsequent denials from the same issuer. Other issuers remain effective. Action folders normalize all folded ancestors. Point and layer selector targets fold one containing folder; no-option issuer targets retain the immediate category. Live selectors require shared inventory. At clothing capacity any removal-locked occupant on the incoming layer prevents force additions. Folder locks constrain user actions and force additions, removals and replacement occupants.',
          { support: 'enforced',
            commandForms: addAny('attachthis', 'attachallthis', 'detachthis', 'detachallthis', 'attachthis_except', 'attachallthis_except', 'detachthis_except', 'detachallthis_except'),
            coveredForms: ['Shared path, no-option root issuer and live point/layer selectors', 'Node/subtree locks, folded folders and issuer-local path exceptions', 'User inventory actions, force actions and clothing availability replies with replacement checks and item-link folder policies'] }),
      },
      tests: withTests('packages/vitest/test/rlv-folderlocks.test.ts'),
    },
    ...['sharedwear', 'unsharedwear', 'sharedunwear', 'unsharedunwear'].map((behaviour): RlvCommandContract => ({
      id: behaviour, forms: [`@${behaviour}=n|y|add|rem`], comparison: 'confirmed difference',
      wikiComparison: 'Shared and unshared locks apply to explicit user wear and removal of inventory clothing and mapped attachments. Both profiles include the shared root itself and hidden descendants. RLVa folds the containing folder and processes shared-folder grants in issuer insertion order; an earlier unshared lock exempts that issuer from a later shared lock. Kokua checks shared and unshared locks independently.',
      profiles: {
        rlv: kokua(['RRInterface::canWear', 'RRInterface::canUnwear', 'RRInterface::canAttachCategory', 'RRInterface::canDetachCategory', 'RRInterface::isUnderRlvShare'],
          'No-option locks deny the matching user action on items whose containing folder is inside or outside the configured shared root. Classification includes the shared root and every descendant, independently of folder names. Missing shared roots make existing folders unshared. Unmapped attachments and items without a containing folder are unrestricted by this family. Shared and unshared locks are independent. Item-link clothing actions and force additions use the same folder classification. Newly received-item exemptions and startup cloud state are outside this contract.',
          { support: 'enforced', commandForms: addNone(behaviour),
            coveredForms: ['No-option add/remove aliases and clear', 'User clothing wear/removal and mapped attachment add/removal, including replacement refusal', 'Shared root, descendants, hidden folders, missing shared root and multiple issuers'] }),
        rlva: firestorm('rlvlocks.cpp', ['RlvHandler::processAddRemCommand', 'RlvFolderLocks::isLockedFolder', 'RlvFolderLocks::getLockedItems', 'RlvFolderLocks::refreshLockedLookups'],
          'No-option locks deny the matching user action using the effective folded containing folder. Shared locks deny the shared subtree; unshared locks deny inventory with a shared-subtree grant. An earlier grant skips later denials from the same issuer; other issuers remain effective. The shared root and hidden descendants are included. Unmapped attachments and items without an effective containing folder are unrestricted by this family. Item-link actions retain profile-specific folder policies; startup state is outside this contract.',
          { support: 'enforced', commandForms: addNone(behaviour),
            coveredForms: ['No-option add/remove aliases and clear', 'User clothing wear/removal and mapped attachment add/removal, including replacement refusal', 'Effective folded folders, shared root, hidden descendants, missing shared root and issuer grant precedence'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sharedwear.test.ts'),
    })),
    {
      id: 'forceremove', forms: ['@detach:<shared-path>=force', '@remoutfit[:<layer>]=force', '@addoutfit[:<layer>]=n|y', '@remoutfit[:<layer>]=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'Shared: direct folder attachments and selected clothing layers are removable; skin, eyes, hair and shape remain worn. Both profiles respect every layer and attachment lock, including the force issuer. Confirmed difference: Kokua layer removal checks ancestor folder names for nostrip, case insensitively, but ignores item-name nostrip; RLVa checks the item and parent name case sensitively and ascends through folded parents. Folder clothing removal and recursive forms have a separate contract.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::forceDetachByName', 'RRInterface::removeItemFromAvatar', 'RRInterface::canUnwear', 'RRInterface::canDetachCategoryAux'],
          'Direct folder attachments plus single no-mod objects in point-named children can be removed. Ordinary descendants survive. Layer and bare removal affect clothing only, across shared and unshared inventory. Force commands do not bypass issuer locks. Folder removal honors item and ancestor nostrip names case insensitively; layer removal honors ancestor folders only. Invalid layer/path options are inert. Explicit clothing add/remove fixture actions honor global and named layer locks. Folder clothing and remoutfit folders are supported; item links resolve target identity; folder locks have a separate contract. Recursive forms have a separate contract.',
          { support: 'enforced',
            commandForms: [...forceAny('remoutfit'), ...addAny('addoutfit', 'remoutfit')],
            coveredForms: ['Direct folder attachment removal with per-item results and subsequent query updates', 'Selected and all clothing layer removal; nonremovable bodyparts', 'Global and named add/remove layer locks, multiple issuers and no force-issuer exemption', 'Case-insensitive folder protection and layer item-name exemption'] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvForceWear::forceFolder', 'RlvForceWear::forceRemove', 'RlvForceWear::isForceDetachable', 'RlvForceWear::isForceRemovable', 'RlvForceWear::isStrippable'],
          'Direct folder attachments plus object items in effective folded children can be removed; ordinary descendants survive. Folder item results follow inventory UUID order. Layer and bare removal affect clothing only, across shared and unshared inventory. Every issuer lock remains effective; a registered valid bridge stays attached. Item and parent nostrip names are case sensitive, ascending through folded parents. Invalid layer/path options fail. Explicit clothing add/remove fixture actions honor global and named layer locks. Folder clothing and remoutfit folders are supported; point-group removal has a separate contract; item links resolve target identity; folder locks have a separate contract. Recursive forms have a separate contract.',
          { support: 'enforced',
            commandForms: [...forceAny('remoutfit'), ...addAny('addoutfit', 'remoutfit')],
            coveredForms: ['Direct and folded folder attachment removal with deterministic per-item results', 'Selected and all clothing layer removal; nonremovable bodyparts', 'Global and named add/remove layer locks, multiple issuers and no force-issuer exemption', 'Case-sensitive item and parent-folder protection; explicit unsupported mixed contents'] }),
      },
      tests: withTests('packages/vitest/test/rlv-forceremove.test.ts'),
    },
    {
      id: 'forceall', forms: ['@attachall:<folder>=force', '@attachallover:<folder>=force', '@attachalloverorreplace:<folder>=force', '@addoutfitall:<folder>=force', '@addoutfitallover:<folder>=force', '@addoutfitalloverorreplace:<folder>=force', '@detachall:<folder>=force', '@remoutfit:<folder>=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Recursive wear includes visible descendants and folded attachment children. Folder removal affects attachments and clothing while preserving bodyparts. Kokua recursive removal includes hidden descendants; RLVa excludes hidden trees except folded objects. Neither profile splits folder options into a list: Kokua ignores pipe annotations on path components; RLVa resolves the literal path. Addoutfitalloverorreplace exists only in Kokua.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::forceAttach', 'RRInterface::forceDetachByName', 'RRInterface::getCategoryUnderRlvShare'],
          'Recursive wear walks visible subfolders in inventory order, including single no-mod objects in point-named hidden children. Each folder applies its own + prefix. Clothing replacement preserves nostrip occupants and removes only the top item before testing the add lock; nostrip protection also applies to automatic top replacement at capacity; a remove-locked layer can still accept added clothing. Replacement is sequential; unnamed objects add at the saved point. Recursive removal includes hidden descendants and respects attachment, layer and nostrip protection. Remoutfit folder forms share direct detach semantics, including clothing. Pipe suffixes annotate each path component, never select additional folders. Semicolons remain literal folder text. Clothing is limited to 60 items; at capacity an unlocked top item can be automatically replaced. Item links resolve target identity and retain folder policies. Folder links, gestures and environment settings remain unsupported; folder locks have a separate contract.',
          { support: 'enforced',
            commandForms: forceAny('attachall', 'attachallover', 'attachalloverorreplace', 'addoutfitall', 'addoutfitallover', 'addoutfitalloverorreplace', 'detachall'),
            coveredForms: ['Recursive attachments and clothing with per-item outcomes and query updates', 'Visible wear descendants, hidden removal descendants and single no-mod folded children', 'Folder add prefixes, clothing replacement, all issuer locks and bodypart preservation', 'Direct remoutfit folder removal and annotated paths; no multi-folder delimiter'] }),
        rlva: firestorm('rlvinventory.cpp', ['RlvWearableItemCollector::onCollectFolder', 'RlvWearableItemCollector::onCollectItem', 'RlvWearableItemCollector::getWearActionNormal', 'RlvForceWear::forceFolder', 'RlvForceHandler<RLV_BHVR_REMOUTFIT>::onCommand'],
          'Recursive wear and removal walk visible descendants. Effective folded children contribute objects, with exactly one object required on wear; folded children do not expose ordinary descendants. Folded clothing can be worn when strippable but is excluded on removal. A + prefix changes replacement to add and descendants inherit that action. The first accepted clothing item per layer replaces strippable occupants; subsequent items add. Physics has one slot: add replaces its occupant unless removal is locked, including automatic replacement of nostrip physics. Removal preserves bodyparts and every issuer lock, bridge and nostrip protection. Remoutfit folders share direct detach semantics. Options resolve one literal path. Addoutfitalloverorreplace has no handler. Clothing is limited to 60 items; at capacity an unlocked top item can be automatically replaced. Item links resolve target identity and retain folder policies; one eligible folder-link target level is included. Gestures and environment settings remain unsupported; folder locks have a separate contract.',
          { support: 'enforced',
            commandForms: forceAny('attachall', 'attachallover', 'attachalloverorreplace', 'addoutfitall', 'addoutfitallover', 'detachall'),
            coveredForms: ['Recursive attachments and clothing with per-item outcomes and query updates', 'Visible descendants, effective folded objects and folded clothing wear', 'Inherited folder add prefixes, first-layer replacement and subsequent adds, all issuer locks and bodypart preservation', 'Direct remoutfit folder removal; literal options and unsupported addoutfitalloverorreplace'] }),
      },
      tests: withTests('packages/vitest/test/rlv-forceall.test.ts'),
    },
    {
      id: 'forcethis', forms: ['attachthis', 'attachthisover', 'attachthisoverorreplace', 'attachallthis', 'attachallthisover', 'attachallthisoverorreplace', 'addoutfitthis', 'addoutfitthisover', 'addoutfitthisoverorreplace', 'addoutfitallthis', 'addoutfitallthisover', 'addoutfitallthisoverorreplace', 'detachthis', 'detachallthis'].map(name => `@${name}[:<point|layer|object-uuid>]=force`),
      comparison: 'confirmed difference',
      wikiComparison: 'These forms resolve the issuing attachment or every worn item at a named point or clothing layer, then wear or remove its shared folder. Object UUIDs identify worn objects. Kokua folds no-mod point folders and resolves resulting paths again; RLVa folds effective folded folders and retains folder identity. The two addoutfit this overorreplace aliases exist only in Kokua.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::getFullPath', 'RRInterface::getItem', 'RRInterface::forceAttach', 'RRInterface::forceDetachByName'],
          'Bare forms select the issuing attachment, including child prims. Point and clothing layer options select all current worn items; UUIDs select a worn object, including child UUIDs. Only shared inventory folders contribute. No-mod items in parenthesised point folders select the parent folder. Paths are resolved with Kokua shared-folder matching. This-family wear forms use direct or recursive attach semantics; over adds and the other forms replace, subject to folder prefixes and locks. Detachthis and detachallthis remove direct or recursive contents with clothing, attachment and nostrip checks. Invalid or empty selections are inert. Item links in selected folders resolve their targets under the force-wear contract.',
          { support: 'enforced',
            commandForms: forceAny('attachthis', 'attachthisover', 'attachthisoverorreplace', 'attachallthis', 'attachallthisover', 'attachallthisoverorreplace', 'addoutfitthis', 'addoutfitthisover', 'addoutfitthisoverorreplace', 'addoutfitallthis', 'addoutfitallthisover', 'addoutfitallthisoverorreplace', 'detachthis', 'detachallthis'),
            coveredForms: ['Issuing attachment, worn point, clothing layer and object UUID selectors', 'No-mod point-folder resolution, shared-root exclusion and multiple folders', 'Direct and recursive wear/removal, aliases, add/replace and existing locks'] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'RlvCommandOptionGetPath', 'RlvHandler::onForceWearCallback', 'RlvInventory::getPath', 'RlvForceWear::forceFolder'],
          'Bare forms select the issuing root attachment; child prims have no inventory item identity and select no folder. Point and clothing layer options select all current worn items. Object UUIDs select owned worn objects; unresolved UUIDs and invalid options fail. Effective folded parents resolve one level upward. Only folders below the shared root contribute; unshared, empty and root-only selections are inert. Direct and recursive wear/removal use shared-folder semantics, including add/replace prefixes and locks. Addoutfitthisoverorreplace and addoutfitallthisoverorreplace are unsupported. Item links in selected folders resolve their targets under the force-wear contract.',
          { support: 'enforced',
            commandForms: forceAny('attachthis', 'attachthisover', 'attachthisoverorreplace', 'attachallthis', 'attachallthisover', 'attachallthisoverorreplace', 'addoutfitthis', 'addoutfitthisover', 'addoutfitallthis', 'addoutfitallthisover', 'detachthis', 'detachallthis'),
            coveredForms: ['Issuing root, worn point, clothing layer and object UUID selectors', 'Effective folded-folder identity and empty, unshared and invalid selectors', 'Direct and recursive wear/removal, supported aliases, add/replace and existing locks'] }),
      },
      tests: withTests('packages/vitest/test/rlv-forcethis.test.ts'),
    },
    {
      id: 'getattach', forms: ['@getattach[:<point>]=<channel>'],
      comparison: 'version/setting dependent',
      wikiComparison: 'Both profiles return a reserved leading zero followed by occupancy for points 1 through 55, or one bit for a named point. Duplicate objects occupy one bit. Root aliases Avatar Center. Invalid names return empty text; RLVa also records a failed-option outcome. The fixture uses the RLVa reference hide-locked default false; lock-filter setting overrides are unsupported.',
      profiles: {
        rlv: kokua(['RRInterface::getAttachments', 'RRInterface::reallyHandleCommand'],
          'Reads existing live linkset attachments for the queried avatar, including HUDs and any bridge fixture. Names match the canonical point table without trimming; root aliases Avatar Center. Uses the shared reply-channel policy.',
          { commandForms: replyForms('getattach'), support: 'enforced',
            coveredForms: ['Full 56-character bitmap in attachment-ID order', 'Named and empty-point queries, root alias, invalid-name empty replies', 'Actual attachment, detachment and duplicate point occupancy, including HUDs'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetAttach', 'RlvAttachPtLookup::initLookupTable', 'RlvSettings::getHideLockedAttach'],
          'Reads the same occupancy with RlvHideLockedAttachments=false. An explicitly identified valid bridge at Center 2 is excluded; absent bridges never create occupancy. Lock-filter overrides and lock enforcement are outside the covered forms.',
          { commandForms: replyForms('getattach'), support: 'enforced',
            coveredForms: ['Full 56-character bitmap in attachment-ID order', 'Named and empty-point queries, root alias, invalid-name empty replies', 'Actual attachment, detachment and duplicate point occupancy, including HUDs', 'Explicit valid bridge identity and reference hide-locked default false'] }),
      },
      tests: withTests('packages/vitest/test/rlv-getattach.test.ts'),
    },
    {
      id: 'getattachnames', forms: ['@getattachnames[:<group>]=<channel>'], comparison: 'confirmed difference',
      wikiComparison: 'The RLV wiki does not specify getattachnames. RLVa returns occupied point names once each in attachment-ID order; Kokua has no query handler. RLVa recognizes head, torso, arms, legs and hud; other options select all points. Its hud group is viewer group 8, including Jaw and newer skeleton points, while HUD points are group 9.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand'], 'No getattachnames query handler; no reply is synthesized and the command remains inspectably unsupported.'),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetAttachNames', 'rlvAttachGroupFromIndex', 'rlvAttachGroupFromString'],
          'Capitalized canonical names are comma-separated in ascending attachment-ID order. Empty occupancy produces an empty reply. Group filters use viewer group IDs; unknown options include all groups. A registered valid bridge is excluded, and locked objects remain visible.',
          { commandForms: replyForms('getattachnames'), support: 'enforced',
            coveredForms: ['All occupied attachment point names, once per point', 'head/torso/arms/legs/hud group filters and unknown-option all-points fallback', 'Valid empty replies and explicit valid bridge exclusion'] }),
      },
      tests: withTests('packages/vitest/test/rlv-getattach.test.ts'),
    },
    {
      id: 'detach', forms: ['@detach[:<point>]=n|add', '@detach[:<point>]=y|rem', '@detach[:<point|uuid|group>]=force', '@detachme[:<option>]=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Wiki describes attachment-local locks and ordered clear/self-detach, without specifying child emitter or malformed-option handling. No-option locks protect the containing attachment and remain scoped to the issuing prim. Self-detach respects every root and child lock, including its own. Kokua resolves a child emitter to its attachment and ignores detachme options. Child UUID force removal resolves to the root in Kokua and is an accepted no-op in RLVa. RLVa child self-detach is inert and nonempty options fail. Named detach locks deny removal in both profiles and additionally deny adding in RLVa. Bare, named point and UUID force removal preserve every issuer lock. Root is an alias for Avatar Center. Simulator detach is separate from a viewer detach attempt; locked inventory attachments use the attachment-recovery contract.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::forceDetachByUuid', 'RRInterface::canDetachWithExplanation', 'RRInterface::detachObject'],
          'Root and child no-option detach locks deny viewer attempts on their attachment until the last relevant issuer removes its lock. detachme resolves the containing attachment, ignores options and respects all of its locks. Unlocked self-detach queues simulator completion and attach(NULL_KEY), surviving issuer script removal. Named detach locks deny removal at the selected point; adding there remains allowed. Bare, point and object UUID force detach respect locks and nostrip protection. Point and all-point target selection uses current attachments and excludes pending wear requests. Child UUIDs resolve to the containing attachment. Locked inventory attachments use the attachment-recovery contract. Direct shared-folder removal has a separate contract.',
          { support: 'enforced', commandForms: [...addAny('detach'), ...forceAny('detach', 'detachme')],
            coveredForms: ['No-option and named point detach n/add and y/rem with per-prim locks', 'Bare and point force removal, root and child UUID selection with lock and nostrip checks; point locks deny removal only', 'Explicit viewer detach attempt and queued force self-detach from root or child', 'Ignored detachme options, lock denial, attach events and llGetAttached state', 'Simulator detach remains independent of viewer locks'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvBehaviourHandler<RLV_BHVR_DETACH>::onCommand', 'RlvForceHandler<RLV_BHVR_DETACHME>::onCommand', 'LLVOAvatarSelf::detachAttachmentIntoInventory', 'RlvAttachmentLocks::canDetach', 'RlvForceRemAttachHandler::onCommand', 'LLVOVolume::isAttachment'],
          'Root and child no-option detach locks deny viewer attempts on the containing attachment. Root detachme respects all its locks; unlocked root self-detach queues simulator completion and attach(NULL_KEY), surviving issuer script removal. Child detachme is a successful no-op, even unlocked; nonempty options fail. Named detach locks deny both adding and removing at the selected point. Bare, point and root UUID force detach respect locks, nostrip and bridge protection. Point and all-point target selection uses current attachments and excludes pending wear requests. Child UUID force removal is an accepted no-op: the selected child is not a root attachment. Bridge exemption settings are unsupported. Point-group removal has a separate contract. Locked inventory attachments use the attachment-recovery contract. Direct shared-folder removal has a separate contract.',
          { support: 'enforced', commandForms: [...addAny('detach'), ...forceAny('detach'), { behaviour: 'detachme', type: 'force', support: 'enforced', option: 'none' }],
            coveredForms: ['No-option and named point detach n/add and y/rem with root and child issuer locks', 'Bare, point and root UUID force removal with lock, nostrip and bridge checks; accepted child UUID no-op; point locks deny add and remove', 'Explicit viewer detach attempt and queued root force self-detach', 'Child self-detach no-op, rejected nonempty options, attach events and llGetAttached state', 'Simulator detach remains independent of viewer locks'] }),
      },
      tests: withTests('packages/vitest/test/rlv-childuuid-groups.test.ts', 'packages/vitest/test/rlv-pointlocks.test.ts', 'packages/vitest/test/rlv-detach.test.ts', 'packages/vitest/test/rlv-relay.test.ts'),
    },
    {
      id: 'attachment-recovery', forms: ['Simulator detach of an attachment protected by @detach or @remattach'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles restore locked inventory attachments to their original point after a simulator detach. Kokua delays and replaces; RLVa adds after inventory saving or a watchdog timeout. User detach attempts still respect locks.',
      profiles: {
        rlv: kokua(['LLViewerJointAttachment::removeObject', 'LLViewerJointAttachment::addObject', 'LLAppViewer::mainLoop', 'RRInterface::attachObjectByUUID'],
          'A locked, nontemporary attachment with inventory identity queues recovery at its original point. At most one item per point is queued. Each new queued item resets the shared 15-second delay. Recovery replaces occupants without checking add or remove locks. Commands and collection wait while recovery is pending, except configured version-query bypass. Failed recovery retries after the elapsed whole seconds exceed 60; new commands then bypass retention, while earlier queued work waits for completion. Success preserves retained prim identities and attachment rules, including across a region change, and releases commands in order. Detach emits attach(NULL_KEY); restored inventory scripts receive on_rez and attach(owner). Notify subscribers receive detached illegally and reattached legally with the canonical point name. Reset and avatar removal cancel recovery. Reattach-delay overrides are unsupported.',
          { file: 'llviewerjointattachment.cpp', support: 'enforced', commandForms: [],
            coveredForms: ['Original point recovery through inventory wear, including add/remove locks and occupied points', 'One queued item per point, shared delay, ordered command retention and retry timeout', 'Detach, rez, attach and notify events; session cancellation'] }),
        rlva: firestorm('rlvlocks.cpp', ['RlvAttachmentLockWatchdog::onDetach', 'RlvAttachmentLockWatchdog::onSavedAssetIntoInventory', 'RlvAttachmentLockWatchdog::onTimer', 'RlvAttachmentLockWatchdog::onAttach'],
          'A locked, nontemporary attachment with inventory identity queues recovery at its original point. Inventory-save acknowledgement requests recovery immediately. The watchdog ticks every 10 seconds from the first pending detach; it requests recovery after more than 15 seconds, including after a failed acknowledged attempt. Later failed watchdog requests retry after more than 30 seconds. Further save acknowledgements can request recovery until the first watchdog attempt. Recovery bypasses wear locks and adds alongside existing occupants. Missing inventory items cancel pending recovery. Completed detach still clears attachment rules; recovery does not restore them. Commands remain available. Detach emits attach(NULL_KEY); restored inventory scripts receive on_rez and attach(owner). Notify subscribers receive detached illegally and reattached legally with the canonical point name. A registered bridge is exempt. Reset and avatar removal cancel recovery.',
          { support: 'enforced', commandForms: [],
            coveredForms: ['Original point recovery through inventory wear without replacing occupants', 'Inventory-save acknowledgement, watchdog fallback, retries and missing-item cancellation', 'Multiple locked items per point; detach, rez, attach and notify events; session cancellation'] }),
      },
      tests: withTests('packages/vitest/test/rlv-reattach.test.ts'),
    },
    {
      id: 'edit-rez',
      forms: ['@edit[:<root-uuid>]=n|add|y|rem', '@editobj:<root-uuid>=n|add|y|rem', '@editworld=n|y', '@editattach=n|y', '@rez=n|y', '@interact=n|y', '@edit_sec[:<root-uuid>]=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'edit UUID options grant root-linkset exceptions; editobj UUID options deny targets. Category locks remain independent. Kokua edit_sec and permissive scope edit exceptions by issuer; RLVa has no edit_sec and edit exceptions stay permissive. interact blocks inventory rez drops and user click sitting. HUDs bypass interaction locks. Direct editor selection is interaction restricted in Kokua, but not RLVa.',
      profiles: {
        rlv: kokua(['RRInterface::canEdit', 'RRInterface::containsWithoutException', 'RRInterface::canTouch', 'RRInterface::canTouchFar'],
          'Explicit editor actions return opened, blocked or unsupported with deciding restrictions. edit and edit_sec accept root UUID grants; secure locks and permissive=n require a grant from each restricting issuer. editobj targets a root UUID. editworld and editattach deny their respective categories, including HUDs for editattach. interact blocks editing non-HUD targets, world touches unless touchme grants access, user sit and inventory rez drops. Own and other attachments bypass the world-touch interaction check. Saved inventory objects rez with fresh keys, retained script state and on_rez events; a no-copy item leaves inventory when rezzed. Missing definitions remain unsupported.',
          { support: 'enforced',
            commandForms: [...addAny('edit', 'edit_sec', 'editobj'), ...addNone('editworld', 'editattach', 'rez', 'interact')],
            coveredForms: ['Editor root grants, targeted denials and independent category locks', 'Secure and permissive edit issuer scope', 'Inventory rez outcomes, frozen action history and object placement', 'Interaction checks for touch, editor selection, inventory rez and user sit; force sit bypass'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canEdit', 'RlvActions::canInteract', 'RlvActions::canRez', 'RlvActions::canTouch', 'RlvBehaviourDictionary::RlvBehaviourDictionary', 'LLToolDragAndDrop::rezObject'],
          'Explicit editor actions apply edit root UUID exceptions, editobj root UUID denials and independent editworld/editattach locks. edit exceptions remain permissive under permissive=n; edit_sec is unsupported. Direct editor selection is not interact restricted. User click touches and sit are interaction restricted before touchme overrides, except HUD touches. Inventory rez drops are denied by rez or interact. Saved object definitions rez with fresh keys, retained script state and on_rez events; a no-copy item leaves inventory when rezzed. Missing definitions remain unsupported. Bare editobj, malformed UUID options, switch options, force forms and other secure variants remain unsupported.',
          { support: 'enforced',
            commandForms: [...addAny('edit', 'editobj'), ...addNone('editworld', 'editattach', 'rez', 'interact')],
            coveredForms: ['Editor root grants, targeted denials and independent category locks', 'Unsupported edit_sec and permissive edit grants', 'Inventory rez outcomes, frozen action history and object placement', 'Interaction checks before touch overrides and user sit; force sit bypass', 'Add/remove aliases, clear and getcommand discovery'] }),
      },
      tests: withTests('packages/vitest/test/rlv-edit.test.ts', 'packages/vitest/test/rlv-getcommand.test.ts'),
    },
    {
      id: 'touch',
      forms: ['@fartouch[:<metres>]=n|y', '@touchfar[:<metres>]=n|y', '@touchall=n|y', '@touchworld[:<root-uuid>]=n|y', '@touchattach[:<uuid>]=n|y', '@touchattachself=n|y', '@touchattachother[:<avatar-uuid>]=n|y', '@touchhud[:<root-uuid>]=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles default to 1.5 metres, take the minimum active distance and use inclusive comparisons. Fractional RLVa thresholds retain float32 square rounding. HUDs bypass touchall and distance limits. Kokua checks distance only on world objects; RLVa also checks other avatars attachments. UUID touchattachother options deny that avatar. RLVa uses touchattach root or wearer exceptions to allow attachments; Kokua has no touchattach exceptions. Root UUIDs identify linkset-wide exceptions; distance uses the clicked prim and picked point.',
      profiles: {
        rlv: kokua(['RRInterface::canTouch', 'RRInterface::canTouchFar', 'RRInterface::updateLimits', 'RRInterface::getMin', 'RRInterface::containsWithoutException'],
          'Avatar touches deliver ordinary touch events only when allowed. World and HUD root UUID exceptions accept secure and permissive issuer scoping. No-option touchattach, touchattachself and touchattachother block their attachment categories without exceptions. touchattachother UUID options target a wearer. Distance options use atof prefixes, default to 1.5, take the minimum across fartouch and touchfar, and compare the float distance directly, so negative radii deny world touches. Invalid text becomes zero. The one-million-metre fallback applies without a smaller limit. The named game HUD login exemption is outside this fixture.',
          { support: 'enforced',
            commandForms: [...addAny('fartouch', 'touchfar', 'touchworld', 'touchworld_sec', 'touchattachother', 'touchhud', 'touchhud_sec'), ...addNone('touchall', 'touchattach', 'touchattachself')],
            coveredForms: ['Add/remove aliases and clear for touch restrictions', 'World.attemptAvatarTouch and checkAvatarTouch with distance, denial reason and restriction snapshots', 'World/HUD UUID exceptions, secure variants and permissive issuer scoping', 'Touch event delivery, clicked child distance and optional global-axis pick offset'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canTouch'],
          'Avatar touches deliver ordinary touch events only when allowed. touchworld and touchhud accept root UUID exceptions. Attachment self checks use object ownership. touchattach root exceptions override both self and other attachment locks; wearer exceptions apply to other attachments. touchattachother avatar UUID options deny that wearer even with touchattach exceptions. touchattachself accepts no option. These exceptions stay permissive under permissive=n. fartouch and touchfar share the minimum float modifier, default to 1.5 and compare double-precision squared distance with the float32 squared radius, so negative radii act as their magnitude and fractional thresholds retain square rounding. Options use stof prefixes; invalid and out-of-range values are unsupported. Explicit infinities and NaN follow float modifier ordering and removal. touchworld_sec and touchhud_sec are unsupported.',
          { support: 'enforced',
            commandForms: [...addAny('fartouch', 'touchfar', 'touchworld', 'touchattach', 'touchattachother', 'touchhud'), ...addNone('touchall', 'touchattachself')],
            coveredForms: ['Add/remove aliases and clear for touch restrictions', 'World.attemptAvatarTouch and checkAvatarTouch with distance, denial reason and restriction snapshots', 'World/HUD and attachment UUID exceptions, targeted wearer denials', 'Touch event delivery, clicked child distance and optional global-axis pick offset'] }),
      },
      tests: withTests('packages/vitest/test/rlv-touch.test.ts', 'packages/vitest/test/rlv-getcommand.test.ts'),
    },
    {
      id: 'touch-exceptions', forms: ['@touchme=n|add|y|rem', '@touchthis:<root-uuid>=n|add|y|rem'],
      comparison: 'confirmed difference',
      wikiComparison: 'touchme overrides every touch restriction for its issuing object. Kokua requires the root issuer; RLVa accepts any prim in the target linkset. touchthis denies an entire root UUID linkset, including HUDs. Other touch exceptions and permissive mode do not override targeted denials.',
      profiles: {
        rlv: kokua(['RRInterface::canTouch', 'RRInterface::isAllowed', 'RRInterface::contains'],
          'No-option touchme on the target root permits every prim in that linkset despite touchall, world, HUD, attachment, distance and touchthis locks from any issuer. A child issuer does not grant access. touchthis with a root UUID denies the entire linkset; a child UUID does not. Bare touchthis, malformed UUID options, touchme options and secure variants have unsupported effects. Removing or clearing grants and locks updates subsequent touch actions.',
          { support: 'enforced', commandForms: [...addNone('touchme'), ...addAny('touchthis')],
            coveredForms: ['Root-issued touchme override across all touch restrictions', 'Root UUID touchthis denials on world objects, attachments and HUDs', 'Add/remove aliases, clear, multiple issuers and unsupported forms'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canTouch', 'RlvHandler::hasBehaviourRoot', 'RlvBehaviourGenericHandler<RLV_OPTION_EXCEPTION>'],
          'No-option touchme from any prim in the target linkset overrides every touch restriction, including targeted touchthis denials from other issuers. touchthis requires a UUID and denies the root linkset, including HUDs; child UUIDs do not target their parent. World and attachment exceptions and permissive mode do not override it. Bare touchthis, malformed UUID options, touchme options and secure variants remain unsupported. Removing or clearing grants and locks updates subsequent touch actions.',
          { support: 'enforced', commandForms: [...addNone('touchme'), ...addAny('touchthis')],
            coveredForms: ['Linkset-wide touchme override from root or child issuer', 'Root UUID touchthis denials on world objects, attachments and HUDs', 'Add/remove aliases, clear, multiple issuers and getcommand discovery'] }),
      },
      tests: withTests('packages/vitest/test/rlv-touchexcept.test.ts', 'packages/vitest/test/rlv-getcommand.test.ts'),
    },
    {
      id: 'attachment-point-locks', forms: ['@addattach[:<point>]=n|y', '@remattach[:<point>]=n|y', '@remattach[:<point|uuid|group|shared-path>]=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Global and named addattach/remattach locks deny adding/removing attachments at their points, including force actions and replacement. Every issuer contributes independently. Remattach force is a synonym of detach; RLVa additionally accepts head, torso, arms, legs and hud groups when no shared folder matches. Kokua has no group selector and treats these names as shared-folder paths. RLVa hud selects viewer group 8, including Jaw and newer skeleton points; screen HUD points in group 9 are excluded. Recursive detachall has no group selector.',
      profiles: {
        rlv: kokua(['RRInterface::canAttachWithExplanation', 'RRInterface::canDetachWithExplanation', 'RRInterface::force'],
          'Global or canonical named point addattach/remattach rules constrain explicit user wear/removal and force actions. Root aliases Avatar Center. Replacement cannot remove locked occupants; add remains possible at a remove-locked point. Remattach force shares the detach contract, including child UUID resolution. Group selectors are unsupported; these names resolve shared-folder paths and missing paths are inert. Unknown point options retain unsupported wire state. User attach requires an explicit canonical point; simulator attachment remains separate.',
          { support: 'enforced', commandForms: [...addAny('addattach', 'remattach'), ...forceAny('remattach')],
            coveredForms: ['Global and named point locks, root alias, independent issuers and clear', 'Explicit user attach/add/replace and detach; force wear and removal honor locks', 'Named, remembered and default force-wear points; remattach force alias'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvBehaviourAddRemAttachHandler::onCommand', 'RlvForceRemAttachHandler::onCommand', 'RlvAttachmentLocks::canAttach', 'RlvCommandOptionHelper::parseOption', 'rlvAttachGroupFromIndex', 'RlvForceWear::isForceDetachable'],
          'Global or canonical named point addattach/remattach rules constrain explicit user wear/removal and force actions. Root aliases Avatar Center. Replacement cannot remove locked occupants; add remains possible at a remove-locked point. Remattach force shares the detach contract, including an accepted child UUID no-op. Head, torso, arms, legs and hud select viewer groups 2, 6, 0/1/3/4, 5/7 and 8 respectively when no shared folder matches. Screen HUD group 9 is excluded. Each current occupant is checked independently for removal protection. Empty groups are successful no-ops; pending wear requests are excluded. Recursive detachall has no group selector. Invalid point lock options have no effect. User attach requires an explicit canonical point; simulator attachment remains separate.',
          { support: 'enforced', commandForms: [...addAny('addattach', 'remattach'), ...forceAny('remattach')],
            coveredForms: ['Global and named point locks, root alias, independent issuers and clear', 'Explicit user attach/add/replace and detach; force wear and removal honor locks', 'Named, remembered and default force-wear points; remattach force alias', 'All five point groups, shared-folder precedence, empty groups and screen HUD exclusion'] }),
      },
      tests: withTests('packages/vitest/test/rlv-pointlocks.test.ts', 'packages/vitest/test/rlv-childuuid-groups.test.ts'),
    },
    ...['getaddattachnames', 'getremattachnames'].map((behaviour): RlvCommandContract => ({
      id: behaviour, forms: [`@${behaviour}[:<group>]=<channel>`], comparison: 'confirmed difference',
      wikiComparison: 'RLVa returns canonical point names in attachment-ID order, with the same group filters as getattachnames. Kokua has no handler. Add names include points where add is permitted, even when replacement is blocked; removal names require at least one force-removable occupant.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand'], 'No query handler; the command stays inspectably unsupported without a synthesized reply.'),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onGetAttachNames', 'RlvAttachmentLocks::canAttach', 'RlvForceWear::isForceDetachable'],
          'Comma-separated capitalized canonical point names follow attachment-ID order. Add names exclude add-locked points. Removal names require at least one occupant without detach/point locks, nostrip or bridge protection. No force-issuer exemption applies. Head, torso, arms, legs and hud filters use viewer groups; unknown options include every group. Empty results reply with empty text.',
          { support: 'enforced', commandForms: replyForms(behaviour),
            coveredForms: ['Available add or force-removable points with lock checks', 'Canonical capitalization, ordering, duplicate occupancy, empty replies and group filters', 'Explicit unsupported Kokua queries and RLVa getcommand discovery'] }),
      }, tests: withTests('packages/vitest/test/rlv-pointlocks.test.ts'),
    })),
    {
      id: 'seating', forms: ['@getsitid[:<option>]=<channel>', '@sit[:<uuid>]=force', '@sitground=force', '@unsit=force', '@sit=n|y', '@unsit=n|y', '@sittp[:<distance>]=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles enforce user sit/stand locks without issuer exceptions and combine sittp distances by minimum with a strict 1.5 m default boundary. Kokua compares signed distance; RLVa compares its square. Both accept hexadecimal and non-finite distance prefixes. Numeric overflow becomes infinity in Kokua and fails conversion in RLVa. Both profiles return null standing and the object root when seated. RLVa ground sitting reports the avatar UUID. Empty/null sit requests ground sitting in RLVa and does nothing in Kokua. Both profiles ground-sit on sitground; from a seat they stand the avatar first and ask for the ground sit once the stand is seen, so the changed event of the seat finds the avatar standing. Both viewers submit force sits without a distance cap and finish simulator-requested autopilot before seating. Explicit simulator responses determine the surface pose and refusal. Object force sit respects sit and seated unsit locks; RLVa force unsit and ground sit exempt the issuing prim.',
      profiles: {
        rlv: kokua(['RRInterface::getSitTargetId', 'RRInterface::force', 'force_sit', 'llagent.cpp: LLAgent::standUp', 'llagent.cpp: LLAgent::sitDown', 'llagent.cpp: LLAgent::onAnimStop', 'RRInterface::getMin', 'handle_object_sit_or_stand', 'llviewermessage.cpp: process_avatar_sit_response', 'llviewermessage.cpp: near_sit_object', 'llagent.cpp: LLAgent::startAutoPilotGlobal', 'llagent.cpp: LLAgent::stopAutoPilot'],
          'Explicit user actions enforce sit, seated unsit and the minimum signed sittp limit at the clicked global point. Decimal and hexadecimal atof prefixes use float precision, accept explicit infinities and NaN, overflow to infinity and underflow to zero. Invalid text means zero. The signed minimum starts at one million metres and ignores NaN and positive infinity. Simulator seating and llUnSit bypass viewer locks. getsitid ignores options and uses normal reply channels. Force sit bypasses sittp without a viewer distance cap and uses free configured targets or explicit simulator surface responses in the same region. Empty/null sit has no target and leaves state unchanged. Sitground ignores its option and does nothing on the ground. Standing, it stops flying and ground-sits unless a bare sit or enforced interact lock exists. Seated, any unsit lock refuses it; otherwise the avatar stands 10 simulator frames (222 ms) after the command (the grid took 8 to 11 frames, mostly 10) and sits on the ground 300 ms later (the delay on the grid varied between 0.265 and 0.53 s in seven runs over two sessions) if those locks still allow it, unless a later object sit request drops it. A later ground sit takes it over, and the first closes as unchanged once the avatar is on the ground. A viewer or RLV teleport, including a standtp return, lands it at once at a destination in the same region; after a script teleport within the region it lands there after its delay. A teleport to another region drops it. No emitter is exempt. Force unsit respects every unsit lock, including its emitter. No script permissions are granted. Simulator responses provide prim-local position and rotation at any distance, explicit refusal and timed autopilot success or failure. AgentSit follows only successful autopilot; the same-linkset seated case bypasses it. Default plain seats within 8 m retain their centre pose; farther plain seats need a response and otherwise refuse as world constraints. Pathfinding, automatic collision placement, avatar body offsets and cross-region seating are outside the fixture. Standtp return travel has a separate contract.',
          { support: 'enforced',
            commandForms: [...replyForms('getsitid'), ...addNone('sit', 'unsit'), ...addAny('sittp'), ...forceAny('sit', 'sitground'), { behaviour: 'unsit', type: 'force', support: 'enforced', option: 'none' }],
            coveredForms: ['Explicit user sit/stand, independent issuers and strict default/custom sittp boundaries', 'Simulator and force action separation', 'Standing, object-root and ground getsitid replies', 'UUID force sit with world occupancy, region, attachment and lifetime checks', 'Empty/null sit without movement', 'Sitground from standing, the ground and a seat, with the ground sit after the stand and lock checks on both', 'Force unsit with global lock checks', 'Action outcomes and normal changed events without script permission grants', 'Far simulator surface placement, refusal and timed autopilot completion with cancellation', 'Hexadecimal, non-finite, overflow and underflow distance prefixes with modifier ordering'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::processReplyCommand', 'RlvForceHandler<RLV_BHVR_SIT>::onCommand', 'RlvForceHandler<RLV_BHVR_SITGROUND>::onCommand', 'RlvHandler::onSitOrStand', 'RlvHandler::processForceCommand', 'RlvActions::canSit', 'RlvActions::canGroundSit', 'rlvhelper.cpp: RlvBehaviourModifier::convertOptionValue', 'rlvhelper.cpp: RlvBehaviourModifier::addValue', 'rlvhelper.cpp: RlvBehaviourModifier::removeValue', 'llviewermessage.cpp: process_avatar_sit_response', 'llviewermessage.cpp: near_sit_object', 'llagent.cpp: LLAgent::startAutoPilotGlobal', 'llagent.cpp: LLAgent::stopAutoPilot'],
          'Explicit user actions enforce sit, seated unsit and the minimum sittp limit squared at the clicked global point. Decimal and hexadecimal stof prefixes use float precision and accept explicit infinities and NaN. Malformed text and numeric overflow or underflow fail conversion. Modifiers use lower-bound insertion and float-value removal, so NaN ordering follows command order and removing a NaN rule leaves its modifier until session reset. Simulator seating and llUnSit bypass viewer locks. Force sit bypasses sittp. getsitid ignores options and uses normal reply channels; ground sitting returns the avatar UUID. Empty/null sit and sitground request ground sitting; sitground ignores its option. From a seat the avatar stands 10 simulator frames (222 ms) after the command (the grid took 8 to 11 frames, mostly 10) and sits on the ground 300 ms later (the delay on the grid varied between 0.265 and 0.53 s in seven runs over two sessions) without a second lock check, unless a standtp return replaces the ground sit; the ground sit is then kept for the next stand from an object that no standtp return takes, and a ground sit from standing forgets it. A later object sit request drops a waiting ground sit; a later ground sit takes it over, and the first closes as unchanged once the avatar is on the ground. A viewer or RLV teleport lands a waiting ground sit at once at a destination in the same region; after a script teleport within the region it lands there after its delay. A teleport to another region drops it. Force unsit and ground sit exempt only the issuing prim from locks; object force sit exempts no emitter. Same-region free configured targets and explicit simulator surface responses update world seating without a viewer distance cap. Responses provide prim-local position and rotation at any distance, explicit refusal and timed autopilot success or failure. AgentSit follows only successful autopilot; the same-linkset seated case bypasses it. Default plain seats within 8 m retain their centre pose; farther plain seats need a response and otherwise refuse as world constraints. Pathfinding, automatic collision placement, avatar body offsets and cross-region seating are outside the fixture. Standtp return travel has a separate contract. No script permissions are granted.',
          { support: 'enforced',
            commandForms: [...replyForms('getsitid'), ...addNone('sit', 'unsit'), ...addAny('sittp'), ...forceAny('sit', 'sitground'), { behaviour: 'unsit', type: 'force', support: 'enforced', option: 'none' }],
            coveredForms: ['Explicit user sit/stand, independent issuers and strict default/custom sittp boundaries', 'Simulator and force action separation', 'Standing, object-root and avatar-UUID ground getsitid replies', 'UUID and empty/null ground force sit with action outcomes', 'Sitground from standing, the ground and a seat, with the ground sit after the stand, the standtp return in its place and the kept ground sit at the next stand', 'World occupancy, region, attachment and lifetime checks', 'Force unsit and ground-sit issuer exceptions', 'Normal changed events without script permission grants', 'Far simulator surface placement, refusal and timed autopilot completion with cancellation', 'Hexadecimal, non-finite, overflow and underflow distance prefixes with modifier ordering'] }),
      },
      tests: withTests('packages/vitest/test/rlv-sit.test.ts', 'packages/vitest/test/rlv-sitground.test.ts', 'packages/vitest/test/ground-sit-replaced-or-teleported.test.ts', 'packages/vitest/test/rlv-sit-enforce.test.ts', 'packages/vitest/test/rlv-sittp-far.test.ts', 'packages/vitest/test/rlv-numbers.test.ts'),
    },
    {
      id: 'standtp', forms: ['@standtp=n|add|y|rem'], comparison: 'confirmed difference',
      wikiComparison: 'Both profiles return after user stand, force unsit, llUnSit and seat deletion, bypassing teleport locks. Kokua also captures the current position when a new rule is added and requires direct parcel teleport routing. RLVa captures object-sit requests, rejects seated object-sit requests and ignores a zero global return origin.',
      profiles: {
        rlv: kokua(['RRInterface::add', 'RRInterface::remove', 'RRInterface::clear', 'force_sit', 'LLAgent::standUp', 'LLVOAvatar::sitDown', 'LLAgent::doTeleportViaLocationLookAt'],
          'Bare standtp add/remove aliases and clear control return travel. Each new issuer rule captures the current global position even while seated; duplicate adds do not refresh it. Viewer object-sit requests from standing capture a fresh origin. Replacing a seat while already sitting also triggers return travel. Standing while the restriction remains active queues return travel only on a parcel with direct teleport routing, defaulting to direct without a parcel fixture. Removal or clear while standing resets the saved origin; removal while seated preserves it. A zero origin is a real destination. Return travel preserves facing, bypasses unsit, sittp, tploc, tplocal and tplm locks, and uses normal attachment teleport and region events. User and force-unsit locks still decide whether a stand can begin. Session reset cancels pending returns and clears saved origins. Alternate defeat settings and persisted login recovery are outside this fixture.',
          { support: 'enforced', commandForms: addNone('standtp'),
            coveredForms: ['Bare add/remove aliases, duplicate suppression, independent issuers and filtered clear', 'User stand, force unsit, llUnSit and removed-seat return paths', 'Sit-time and add-time origins, direct parcel routing and zero coordinates', 'Teleport restriction bypass, preserved facing and attachment changed events'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::onSitOrStand', 'RlvForceHandler<RLV_BHVR_SIT>::onCommand', 'RlvActions::canSit', 'handle_object_sit', 'RlvUtil::forceTp'],
          'Bare standtp add/remove aliases and clear control return travel. Viewer object-sit requests while standing capture the global origin. Adding a rule after sitting does not capture a new origin. User and forced object-sit requests while seated are refused under standtp. Standing with an active rule and a nonzero saved origin queues a forced teleport after unparenting and clears that origin immediately. Removing the rule does not cancel an already queued return. Ground sit alone captures no origin; changing from an object to ground can trigger return travel. User and force-unsit locks still decide whether a stand can begin. Returns bypass unsit, sittp, tploc, tplocal and tplm locks, preserve facing and deliver normal attachment teleport and region events. Parcel routing does not inhibit the return. Session reset cancels pending returns and clears saved origins. Persisted login recovery is outside this fixture.',
          { support: 'enforced', commandForms: addNone('standtp'),
            coveredForms: ['Bare add/remove aliases, independent issuers and filtered clear', 'User stand, force unsit, llUnSit and removed-seat return paths', 'Object-sit origin capture, seated sit denial and zero-origin guard', 'Queued returns independent of later unlock, teleport restriction bypass and attachment events'] }),
      }, tests: withTests('packages/vitest/test/rlv-standtp.test.ts'),
    },
    {
      id: 'teleport', forms: ['@tpto:<x>/<y>/<z>[;<angle>]=force', '@tpto:<region>/<x>/<y>/<z>[;<angle>]=force', '@tploc=n|y', '@tplocal[:<distance>]=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles resolve global and named-region locations. Kokua uses decimal integer prefixes, making hexadecimal and non-finite coordinates zero, and ignores the supplied facing angle. RLVa scans hexadecimal and non-finite coordinates as doubles globally and floats in named regions; its angles accept explicit special values but reject numeric range errors. RLVa preserves fractions and applies the angle in radians. RLVa classifies local moves by XY distance below 256 m and checks XYZ distance against strict sittp and tplocal limits; its bare tplocal limit is 1.5 m and the maximum is 256 m. Kokua applies tploc to all moves and an inclusive tplocal distance in the same region. Both apply parcel landing routing, owner and estate exemptions, and terrain clearance to forced location travel.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::forceTeleport', 'RRInterface::forceTeleportCallback', 'RRInterface::getMin'],
          'Slash fields discard empties and pad to three; integer prefixes truncate fractions and invalid fields mean zero. Three fields are global, four name a region. Angles do not set facing. Bare issuer tploc, tplocal, unsit and sittp locks lift temporarily for global moves and are restored before named-region callbacks. Named angles preserve orientation and refuse any sittp lock. All location moves obey remaining tploc and seated unsit; same-region moves obey the inclusive signed minimum tplocal distance. Decimal integer prefixes make hexadecimal and non-finite coordinate fields zero. Overflowing integer coordinates remain unsupported. Angles accept atof prefixes, including hexadecimal and non-finite values, without changing facing. Unknown regions and uncovered coordinates refuse without changing avatar state. Teleport action records and normal stand events do not grant simulator permissions. The avatar moves 220 ms after the command, and a later @tpto replaces one still on its way. Force sit requests still on their way are then refused, force stands close as unchanged, and force ground sits land at a destination in the same region and are refused for another region. Worn scripts hear a region change 640 ms after the avatar leaves. Forced location travel applies parcel routing before standing: landing-point arrivals use the configured position and facing, anywhere permits the requested position, and blocked parcels divert to the nearest available location in the region or refuse if none exists. Parcel owners and configured estate owners/managers bypass routing. Final heights use bilinear terrain with a fixed 0.975 m settled clearance. Collision geometry, telehubs and camera pose are outside the fixture.',
          { support: 'enforced',
            commandForms: [...forceAny('tpto'), { behaviour: 'tploc', type: 'add', support: 'enforced', option: 'none' }, ...addAny('tplocal')],
            coveredForms: ['Global and named-region coordinates, integer-prefix and partial-field parsing', 'Issuer restoration, seated locks and profile-specific local distance checks', 'Known-region boundaries, unknown-region refusal, action results and simulator permission separation', 'Parcel landing points and facing, anywhere and blocked routing, parcel/estate exemptions and terrain clearance', 'Hexadecimal and non-finite coordinates and angles, coordinate precision and range errors'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvForceHandler<RLV_BHVR_TPTO>::onCommand', 'RlvHandler::onTeleportCallback', 'RlvActions::isLocalTp', 'RlvActions::canTeleportToLocal', 'RlvActions::canTeleportToLocation', 'rlvhelper.cpp: RlvCommandOptionHelper::parseOption<float>', 'rlvhelper.cpp: RlvCommandOptionHelper::parseOption<LLVector3>', 'rlvhelper.cpp: RlvCommandOptionHelper::parseOption<LLVector3d>', 'v3math.h: LLVector3::normalize'],
          'Global floating vectors are tried before four-field named-region vectors. Final coordinate suffixes and angle prefixes are accepted; malformed and empty angles fail. Extra semicolon fields are ignored. Angles in radians request a horizontal facing direction. Only the force issuer is exempt from lock presence checks; distance modifiers use the global minimum. Moves within 256 m in XY obey strict XYZ sittp and tplocal limits, including vertical moves and nearby region crossings. Bare tplocal defaults to 1.5 m and its maximum is 256 m. Longer moves obey tploc. All seated moves obey foreign unsit. tplm and UUID tploc options do not block or grant exceptions for location travel. Coordinate scans accept decimal, hexadecimal and non-finite prefixes, with double precision globally and float precision in named regions. Coordinate overflow and underflow follow those precisions. Angles use stof: explicit infinities and NaN normalize to zero facing requests, while numeric overflow and underflow fail. World fixtures refuse non-finite destinations before mutation. Distance modifiers share the seating conversion and ordering rules; tplocal caps the selected value at 256 m, including NaN. Explicit World regions resolve case-insensitively with half-open boundaries; unknown destinations refuse without mutation. Actions stand normally without granting simulator permissions. The avatar moves 220 ms after the command, and a later @tpto replaces one still on its way. Force sit requests still on their way are then refused, force stands close as unchanged, and force ground sits land at a destination in the same region and are refused for another region. Worn scripts hear a region change 640 ms after the avatar leaves. Forced location travel applies parcel routing before standing: landing-point arrivals use the configured position and facing, anywhere permits the requested position, and blocked parcels divert to the nearest available location in the region or refuse if none exists. Parcel owners and configured estate owners/managers bypass routing. Final heights use bilinear terrain with a fixed 0.975 m settled clearance. Collision geometry, telehubs and camera pose are outside the fixture.',
          { support: 'enforced',
            commandForms: [...forceAny('tpto'), { behaviour: 'tploc', type: 'add', support: 'enforced', option: 'none' }, ...addAny('tplocal')],
            coveredForms: ['Floating global and named-region destinations, prefix/suffix parsing and radian facing', 'XYZ local limits, maximum distance, issuer exemptions and distant tploc locks', 'Known-region boundaries, unknown-region refusal, seated actions and permission separation', 'Parcel landing points and facing, anywhere and blocked routing, parcel/estate exemptions and terrain clearance', 'Hexadecimal and non-finite coordinates and angles, coordinate precision and range errors'] }),
      },
      tests: withTests('packages/vitest/test/rlv-tpto.test.ts', 'packages/vitest/test/rlv-tplanding.test.ts', 'packages/vitest/test/rlv-numbers.test.ts', 'packages/vitest/test/teleport-travel-time.test.ts'),
    },
    {
      id: 'user-teleport', forms: ['@tplm=n|add|y|rem', 'User landmark and map teleports'],
      comparison: 'confirmed difference',
      wikiComparison: 'Landmark travel obeys tplm and map travel obeys location policy. Kokua applies tploc to all map moves and inclusive tplocal limits in the same region. RLVa uses XY distance below 256 m to select strict XYZ sittp and tplocal checks, otherwise tploc. Both respect seated unsit without issuer exemptions.',
      profiles: {
        rlv: kokua(['LLAgent::doTeleportViaLandmark', 'LLAgent::doTeleportViaLocation'],
          'Landmarks supply resolved global coordinates and obey every bare tplm lock, independent of tploc and local-distance limits. Map moves obey every bare tploc lock and the inclusive signed minimum tplocal distance in the same region. Both obey seated unsit. No issuer is exempt. Unknown destinations and foreign avatars refuse without mutation. Optioned tplm and tploc have unsupported effects. Home travel, startup scheduling and simulator landing adjustments are outside these actions.',
          { file: 'llagent.cpp', support: 'enforced', commandForms: addNone('tplm'),
            coveredForms: ['No-option tplm add/remove aliases and clear', 'Explicit user landmark and map actions with deciding restrictions', 'Immutable outcomes, normal stand and attachment events without script teleport permissions'] }),
        rlva: firestorm('llagent.cpp', ['LLAgent::teleportViaLandmark', 'LLAgent::teleportViaLocation', 'RlvActions::isLocalTp', 'RlvActions::canTeleportToLocal', 'RlvActions::canTeleportToLocation'],
          'Landmarks supply resolved global coordinates and obey every bare tplm lock, independent of tploc and local-distance limits. Map moves below 256 m in XY obey strict XYZ sittp and tplocal limits, including nearby region crossings; farther moves obey bare tploc. Bare tplocal is 1.5 m and its maximum is 256 m. Both obey seated unsit. No issuer is exempt. Outcomes retain deciding restrictions and resulting state; moves use normal stand and attachment events without script permissions. Unknown destinations and foreign avatars refuse without mutation. Optioned tplm and tploc have unsupported effects. Home travel, startup scheduling and simulator landing adjustments are outside these actions.',
          { support: 'enforced', commandForms: addNone('tplm'),
            coveredForms: ['No-option tplm add/remove aliases and clear', 'Explicit user landmark and map actions with deciding restrictions', 'Strict XYZ distance boundaries, nearby region crossings and seated unsit'] }),
      },
      tests: withTests('packages/vitest/test/rlv-usertp.test.ts'),
    },
    {
      id: 'teleport-offers', forms: ['@tplure[:<avatar-uuid>]=n|add|y|rem', '@tplure_sec[:<avatar-uuid>]=n|add|y|rem', '@accepttp[:<avatar-uuid>]=n|add|y|rem', '@accepttp_sec[:<avatar-uuid>]=n|add|y|rem', 'Receive and respond to avatar teleport offers'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles check tplure exceptions and seated unsit before accepttp auto-acceptance. Secure tplure and permissive scope exceptions by issuer. RLVa also supports accepttp_sec; Kokua retains that wire rule without auto-accepting. Map and landmark locks do not constrain offers.',
      profiles: {
        rlv: kokua(['LLIMProcessing::processNewMessage', 'RRInterface::containsWithoutException', 'lure_callback', 'LLAgent::doTeleportViaLure'],
          'Offers supply resolved global coordinates and retain immutable receipt and response snapshots. tplure and tplure_sec block receipt unless the sender has the required exceptions; seated unsit also blocks. accepttp auto-accepts globally or by sender only after those checks. accepttp_sec remains unsupported. Pending callbacks do not recheck later restrictions. Only the original recipient can consume a pending offer once. Accepted offers use ordinary avatar teleport movement without script permissions. Unknown destinations and foreign avatars refuse. Maturity, mute, busy, friend preferences, administrator offers and simulator landing adjustments are outside the fixture.',
          { file: 'llimprocessing.cpp', support: 'enforced', commandForms: addAny('tplure', 'tplure_sec', 'accepttp'),
            coveredForms: ['Global and sender-specific tplure and accepttp', 'Secure tplure exceptions and permissive issuer scope', 'Pending offer acceptance, decline, auto-acceptance and normal avatar teleport events'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canAcceptTpOffer', 'RlvActions::autoAcceptTeleportOffer', 'RlvHandler::isException', 'lure_callback', 'LLAgent::doTeleportViaLure'],
          'Offers supply resolved global coordinates and retain immutable receipt and response snapshots. tplure and tplure_sec block receipt unless the sender has the required exceptions; seated unsit also blocks. accepttp and accepttp_sec auto-accept globally or by sender only after those checks. Pending callbacks do not recheck later restrictions. Only the original recipient can consume a pending offer once. Accepted offers use ordinary avatar teleport movement without script permissions. Unknown destinations and foreign avatars refuse. Maturity, mute, busy, friend preferences, administrator offers and simulator landing adjustments are outside the fixture.',
          { support: 'enforced', commandForms: addAny('tplure', 'tplure_sec', 'accepttp', 'accepttp_sec'),
            coveredForms: ['Global and sender-specific tplure and accepttp including secure aliases', 'Secure tplure exceptions and permissive issuer scope', 'Pending offer acceptance, decline, auto-acceptance and normal avatar teleport events'] }),
      },
      tests: withTests('packages/vitest/test/rlv-tplure.test.ts'),
    },
    {
      id: 'teleport-requests', forms: ['@tprequest[:<avatar-uuid>]=n|add|y|rem', '@tprequest_sec[:<avatar-uuid>]=n|add|y|rem', '@accepttprequest[:<avatar-uuid>]=n|add|y|rem', '@accepttprequest_sec[:<avatar-uuid>]=n|add|y|rem', 'Receive and respond to requests to teleport to another avatar'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles check tprequest exceptions before accepttprequest automatic acceptance. Secure tprequest and permissive scope exceptions by issuer. RLVa also supports accepttprequest_sec; Kokua retains that wire rule without auto-accepting. Accepting a request sends an ordinary teleport offer to the requester.',
      profiles: {
        rlv: kokua(['LLIMProcessing::processNewMessage', 'RRInterface::containsWithoutException', 'teleport_request_callback', 'send_lures'],
          'Requests retain immutable receipt and response snapshots. tprequest and tprequest_sec block receipt unless the requester has the required exceptions. accepttprequest auto-accepts globally or by requester after those checks. accepttprequest_sec remains unsupported. Only the original recipient can consume a pending request once. Pending callbacks do not recheck later restrictions. Acceptance sends an ordinary offer to the requester at the host location when responding; its receipt and travel obey the requester offer policy. Host unsit, tplure, map and landmark locks do not block requests. Foreign and self requests refuse. Maturity, mute, busy and friend preferences, outgoing message filtering and simulator landing adjustments are outside the fixture.',
          { file: 'llimprocessing.cpp', support: 'enforced', commandForms: addAny('tprequest', 'tprequest_sec', 'accepttprequest'),
            coveredForms: ['Global and requester-specific tprequest and accepttprequest', 'Secure tprequest exceptions and permissive issuer scope', 'Pending request acceptance, decline and automatic acceptance through ordinary offers'] }),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::canAcceptTpRequest', 'RlvActions::autoAcceptTeleportRequest', 'RlvHandler::isException', 'RlvBehaviourDictionary', 'teleport_request_callback', 'send_lures'],
          'Requests retain immutable receipt and response snapshots. tprequest and tprequest_sec block receipt unless the requester has the required exceptions. accepttprequest and accepttprequest_sec auto-accept globally or by requester after those checks. Only the original recipient can consume a pending request once. Pending callbacks do not recheck later restrictions. Acceptance sends an ordinary offer to the requester at the host location when responding; its receipt and travel obey the requester offer policy. Host unsit, tplure, map and landmark locks do not block requests. Foreign and self requests refuse. Maturity, mute, busy and friend preferences, outgoing message filtering and simulator landing adjustments are outside the fixture.',
          { support: 'enforced', commandForms: addAny('tprequest', 'tprequest_sec', 'accepttprequest', 'accepttprequest_sec'),
            coveredForms: ['Global and requester-specific tprequest and accepttprequest including secure aliases', 'Secure tprequest exceptions and permissive issuer scope', 'Pending request acceptance, decline and automatic acceptance through ordinary offers'] }),
      },
      tests: withTests('packages/vitest/test/rlv-tprequest.test.ts'),
    },
    {
      id: 'camera-unlock', forms: ['@setcam_unlock|camunlock=n|y'],
      comparison: 'shared', wikiComparison: 'Both profiles reset to an avatar-following camera and prevent unlocking. Removal permits later camera changes without restoring the previous pose.',
      profiles: {
        rlv: kokua(['RRInterface::refresh', 'LLAgentCamera::unlockView'],
          'The two aliases independently lock unlocking and reset to the rear preset on addition. Permission-gated position and rotation reads use the following camera. Removal and clear release the lock without undoing the reset.',
          { support: 'enforced', coveredForms: ['Rear-view reset, persistent following and alias removal'], commandForms: addNone('setcam_unlock', 'camunlock') }),
        rlva: firestorm('rlvhandler.cpp', ['RlvBehaviourToggleHandler<RLV_BHVR_SETCAM_UNLOCK>', 'RlvBehaviourToggleHandler<RLV_BHVR_SETCAM>'],
          'Both names lock unlocking and reset view on activation. Exclusive control selects the primary issuer unlock rule. Removal does not restore a previous pose. Rear-view eye defaults to -3/0/0.75, focus to 1/0/1, and scale to 1. setRlvCameraPreset supplies explicit preset offsets and the joint/head anchor; default anchor is avatar position. Skeleton animation, collision, smoothing and camera lag are outside the fixture.',
          { support: 'enforced', coveredForms: ['Rear-view pose reset, aliases and exclusive issuer scope'], commandForms: addNone('setcam_unlock', 'camunlock') }),
      }, tests: withTests('packages/vitest/test/rlv-camlock.test.ts'),
    },
    {
      id: 'camera-control', forms: ['@setcam=n|y', '@setcam_mouselook=n|y', '@setcam_eyeoffset[:<x/y/z>]=n|y|force', '@setcam_eyeoffsetscale[:<scale>]=n|y|force', '@setcam_focusoffset[:<x/y/z>]=force'],
      comparison: 'confirmed difference', wikiComparison: 'RLVa supports exclusive control, mouselook prevention and preset overrides. Kokua has no handlers for these controls. RLVa rejects empty offset restrictions and all focus-offset restrictions, but accepts vector force options.',
      profiles: {
        rlv: kokua(['RRInterface::refresh', 'RRInterface::force', 'RRInterface::reallyHandleCommand'],
          'No setcam, setcam_mouselook, setcam_eyeoffset, setcam_eyeoffsetscale or setcam_focusoffset handlers. Stored wire restrictions remain unsupported.'),
        rlva: firestorm('rlvhandler.cpp', ['RlvBehaviourToggleHandler<RLV_BHVR_SETCAM>', 'RlvBehaviourToggleHandler<RLV_BHVR_SETCAM_MOUSELOOK>', 'RlvForceCamEyeFocusOffsetHandler', 'RlvBehaviourCamEyeFocusOffsetHandler', 'RlvBehaviourModifier::convertOptionValue', 'LLAgentCamera::switchCameraPreset', 'LLControlVariable::setDefaultValue', 'LLAgentCamera::calcCameraPositionTargetGlobal'],
          'One issuer may hold setcam; repeated acquisition fails with failed-camera-lock. Its distance and FOV modifiers take precedence and other issuers cannot force FOV or offsets. When only other issuers have a bound, queries are empty but the active modifier uses its default: zero or unlimited distance and pi/3 FOV. Other-issuer origin limits still select the origin clamp pipeline with these defaults. Unsorted eye/scale modifiers retain first-added precedence regardless of setcam. Offset force changes fail while any offset restriction exists. Empty force options reset individual controls. Empty offset restrictions fail, and focus-offset restrictions have no accepted form because the modifier converter lacks Vector3d. Entering the override preset copies rear-view defaults and resets all controls, including the value that triggered entry. Later force and modifier changes update the controls. Releasing the preset discards its active overrides. Slash vectors accept trailing text. Eye and focus offsets rotate with the avatar; eye scale multiplies the eye offset. Seated offsets take precedence. The first global mouselook-lock activation exits mouselook even for a nonprimary issuer. Later entry uses the primary issuer and camera minimum; additional nonprimary locks do not repeat the initial exit. Removal does not re-enter mouselook. Camera reads retain simulator tracking permission requirements. Explicit preset/head inputs use setRlvCameraPreset; rendering, skeleton animation, smoothing and collision are outside the fixture.',
          { support: 'enforced', coveredForms: ['Exclusive control and competing issuer rejection', 'Offset add/remove/force, defaults, parsing and pose reads', 'Mouselook exclusion and release'],
            commandForms: [
              ...addNone('setcam', 'setcam_mouselook'),
              ...addAndForce('setcam_eyeoffset', 'setcam_eyeoffsetscale'),
              ...forceAny('setcam_focusoffset'),
            ] }),
      }, tests: withTests('packages/vitest/test/rlv-camlock.test.ts'),
    },
    {
      id: 'camera-fov', forms: ['@setcam_fov[:<radians>]=force', '@setcam_fovmin:<radians>=n|y', '@setcam_fovmax:<radians>=n|y', '@getcam_fov=<channel>', '@getcam_fovmin=<channel>', '@getcam_fovmax=<channel>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles use radians and strongest issuer bounds. Precision, unset replies, malformed options, contradictory limits and final-limit removal differ. The fixture uses a 1.4242 viewport aspect ratio; rendered effects are unsupported.',
      profiles: {
        rlv: kokua(['RRInterface::force', 'RRInterface::updateCameraLimits', 'RRInterface::getMin', 'RRInterface::getMax', 'LLViewerCamera::setDefaultFOV'],
          'Six-decimal queries round exact halves to even and use float zoom reciprocals; unset minimum/maximum are 0.000001/-0.000001. Empty limits mean 1.5, invalid numeric prefixes mean zero, and zero limits have no effect. Contradictory bounds collapse to the minimum FOV. Removal leaves the current lens unchanged. Force without an angle means zero, clamped to the viewport minimum. Queries ignore options. Camera tracking permission is still required for script FOV reads.',
          { support: 'enforced', coveredForms: ['Per-avatar force/query and user lens attempts', 'Aggregated per-prim limits, removal, clear and emitter collection', 'Numeric prefixes, empty and non-finite values, fixed viewport range', 'Permission-gated llGetCameraFOV'],
            commandForms: [...addAny('setcam_fovmin', 'setcam_fovmax'), ...forceAny('setcam_fov'), ...replyForms('getcam_fov', 'getcam_fovmin', 'getcam_fovmax')] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvForceHandler<RLV_BHVR_SETCAM_FOV>::onCommand', 'RlvBehaviourSetCamFovHandler::onCommand', 'RlvReplyCamMinMaxModifierHandler::onCommand', 'RlvActions::getCameraFOVLimits'],
          'Three-decimal queries round exact halves to even, preserve negative zero, use fixed notation for large finite bounds and distinguish unset limits with empty replies. Numeric prefixes and explicit nan/inf are accepted; invalid, empty and float overflow/underflow limits are rejected. NaN modifier removal leaves a query-visible NaN even after its wire rule is removed. Force without an angle resets to pi/3. Bounds clamp before the viewport range; contradictory limits choose the minimum for an input below it, otherwise the maximum. Final-limit removal restores the saved lens. The first limit saves the current lens only when CameraAngle persistence is enabled, otherwise pi/3; user lens changes preserve the existing persistence mode. Query options deliver empty replies. Script FOV reads still require tracking permission.',
          { support: 'enforced', coveredForms: ['Per-avatar force/query and user lens attempts', 'Strongest per-prim limits, removal, clear, collection and saved-lens restoration', 'Three-decimal and empty replies, numeric prefixes and non-finite values', 'Permission-gated llGetCameraFOV'],
            commandForms: [...addAny('setcam_fovmin', 'setcam_fovmax'), ...forceAny('setcam_fov'), ...replyForms('getcam_fov', 'getcam_fovmin', 'getcam_fovmax')] }),
      },
      tests: withTests('packages/vitest/test/rlv-camera.test.ts'),
    },
    {
      id: 'camera-distance',
      forms: ['@setcam_avdistmin:<metres>=n|y', '@setcam_avdistmax:<metres>=n|y', '@camdistmin:<metres>=n|y', '@camdistmax:<metres>=n|y', '@camzoommin[:<multiplier>]=n|y', '@camzoommax[:<multiplier>]=n|y', '@getcam_avdistmin=<channel>', '@getcam_avdistmax=<channel>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Avatar distance bounds constrain camera poses around an explicit joint reference. Deprecated zoom commands constrain the lens rather than camera distance. Their FOV directions differ between profiles. Current-distance and zoom queries have profile-specific availability.',
      profiles: {
        rlv: kokua(['RRInterface::updateCameraLimits', 'RRInterface::reallyHandleCommand', 'LLAgentCamera::calcCameraPositionTargetGlobal'],
          'Distance aliases aggregate together. Empty bounds mean 1.5, invalid numeric text means zero, and contradictory minimum collapses to maximum. The default distance range is -1000000 to 750000 metres, including the default drawing-distance cap. Six-decimal bound queries ignore options. camzoommin bounds minimum magnification and camzoommax bounds maximum magnification, with empty multiplier 1.5 and zero removing that zoom bound. getcam_zoommin, getcam_zoommax and getcam_zoom are supported; getcam_avdist is unsupported. Mouselook bypasses distance clamping. Coincident camera and reference positions with a positive minimum produce non-finite coordinates. Joint positions are explicit fixtures, defaulting to avatar position.',
          { support: 'enforced', coveredForms: ['Avatar distance aliases and pose reads', 'Zoom multiplier bounds and queries', 'Removal, clear, collection, multiple issuers and numeric conversion'],
            commandForms: [...addAny('setcam_avdistmin', 'setcam_avdistmax', 'camdistmin', 'camdistmax', 'camzoommin', 'camzoommax'), ...replyForms('getcam_avdistmin', 'getcam_avdistmax')] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'RlvReplyCamMinMaxModifierHandler::onCommand', 'RlvReplyHandler<RLV_BHVR_GETCAM_AVDIST>::onCommand', 'RlvBehaviourCamZoomMinMaxHandler::onCommand', 'RlvActions::getCameraAvatarDistanceLimits', 'LLAgentCamera::clampCameraPosition'],
          'Distance aliases aggregate strongest minimum/maximum modifiers. Empty or invalid bounds are rejected; numeric prefixes and explicit non-finite values follow float parsing. Three-decimal queries distinguish unset bounds with empty replies and reject options with an empty reply. Contradictory modifiers remain independently queryable; position clamping checks maximum before minimum. getcam_avdist reports camera distance from avatar position, separately from the joint reference. camzoommin maps to minimum FOV and camzoommax to maximum FOV using pi/3 divided by the multiplier, default multiplier 1. Removing a final zoom alias keeps the current lens instead of restoring the saved FOV. Zoom queries are unsupported. Mouselook bypasses distance clamping. Coincident camera and reference positions with a positive minimum produce non-finite coordinates. Joint positions are explicit fixtures, defaulting to avatar position.',
          { support: 'enforced', coveredForms: ['Avatar distance aliases, current-distance query and pose reads', 'Deprecated zoom aliases sharing FOV modifiers', 'Removal, clear, collection, multiple issuers and numeric conversion'],
            commandForms: [...addAny('setcam_avdistmin', 'setcam_avdistmax', 'camdistmin', 'camdistmax', 'camzoommin', 'camzoommax'), ...replyForms('getcam_avdistmin', 'getcam_avdistmax')] }),
      },
      tests: withTests('packages/vitest/test/rlv-camera-distance.test.ts'),
    },
    {
      id: 'camera-distance-query', forms: ['@getcam_avdist=<channel>'],
      comparison: 'confirmed difference', wikiComparison: 'RLVa reports camera distance from avatar position. Kokua has no current-distance query handler.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand'], 'No getcam_avdist query handler. Numeric parameters remain unsupported.'),
        rlva: firestorm('rlvhandler.cpp', ['RlvReplyHandler<RLV_BHVR_GETCAM_AVDIST>::onCommand'],
          'Three-decimal current distance from the seated camera eye when applicable, otherwise the fixture position, relative to avatar position, independently of the explicit joint reference used for clamping. Nonempty options return an empty reply with failed-option. Viewer queries need no simulator camera permission.',
          { support: 'enforced', coveredForms: ['Current camera distance and invalid query options'], commandForms: replyForms('getcam_avdist') }),
      },
      tests: withTests('packages/vitest/test/rlv-camera-distance.test.ts'),
    },
    {
      id: 'camera-zoom-query', forms: ['@getcam_zoom=<channel>', '@getcam_zoommin=<channel>', '@getcam_zoommax=<channel>'],
      comparison: 'confirmed difference', wikiComparison: 'Kokua exposes current and bounded zoom multipliers; RLVa has no zoom query handlers.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand', 'RRInterface::updateCameraLimits'],
          'Six-decimal current magnification pi/3 divided by FOV, and aggregated minimum/maximum magnification. Unset bounds are -1000000 and 1000000. Options are ignored. Lens limits and zoom aliases both affect the effective magnification bounds.',
          { support: 'enforced', coveredForms: ['Current, minimum and maximum magnification queries'], commandForms: replyForms('getcam_zoom', 'getcam_zoommin', 'getcam_zoommax') }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary'], 'No getcam_zoom, getcam_zoommin or getcam_zoommax handlers. Numeric parameters remain unsupported.'),
      },
      tests: withTests('packages/vitest/test/rlv-camera-distance.test.ts'),
    },
    {
      id: 'camera-origin', forms: ['@setcam_origindistmin:<metres>=n|y', '@setcam_origindistmax:<metres>=n|y'],
      comparison: 'confirmed difference', wikiComparison: 'RLVa origin distance limits use the default camera origin. A locked avatar distance takes precedence; otherwise active origin limits take precedence over avatar distance bounds. Neither profile has origin-distance queries.',
      profiles: {
        rlv: kokua(['RRInterface::updateCameraLimits', 'RRInterface::reallyHandleCommand'], 'No origin-distance limit or query handlers. Wire restrictions may be retained but remain unsupported.'),
        rlva: firestorm('rlvactions.cpp', ['RlvActions::getCameraOriginDistanceLimits', 'LLAgentCamera::calcCameraPositionTargetGlobal', 'LLAgentCamera::clampCameraPosition'],
          'Strongest minimum and maximum constrain position around an explicit region-space camera origin. Without an explicit origin the fixture pose is the origin. Equal avatar distance bounds override origin limits; otherwise origin limits override avatar bounds. Empty options fail. Origin query names have no handlers. Skeleton offsets, smoothing and collisions are outside the fixture.',
          { support: 'enforced', coveredForms: ['Origin-distance pose clamping and avatar-lock precedence', 'Explicit camera-origin fixture state'],
            commandForms: addAny('setcam_origindistmin', 'setcam_origindistmax') }),
      },
      tests: withTests('packages/vitest/test/rlv-camera-distance.test.ts'),
    },
    {
      id: 'camera-silhouette', forms: ['@setcam_avdist:<metres>=n|y'],
      comparison: 'confirmed difference', wikiComparison: 'RLVa setcam_avdist selects an avatar silhouette threshold, independently of the camera position limits. The fixture exposes the aggregated threshold as viewer state; rendering is outside the fixture.',
      profiles: {
        rlv: kokua(['RRInterface::updateCameraLimits'], 'No setcam_avdist handler. The wire restriction remains inspectably unsupported.'),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'LLVOAvatar::isRlvSilhouette'],
          'Strongest numeric threshold is exposed as silhouetteDistance. It does not move the camera. Empty and invalid options fail. No rendering or silhouette query is implemented.',
          { support: 'state-only', coveredForms: ['Aggregated silhouetteDistance viewer state, removal and clear'],
            commandForms: [{ behaviour: 'setcam_avdist', type: 'add', support: 'state-only', option: 'any' }] }),
      },
      tests: withTests('packages/vitest/test/rlv-camera-distance.test.ts'),
    },
    {
      id: 'viewer-ui', forms: ['@showinv|showloc|showminimap|showworldmap|shownearby=n|y', '@shownames[_sec][:<uuid>]=n|y', '@shownametags[_sec][:<uuid>|<distance>]=n|y', '@showhovertext:<uuid>=n|y', '@showhovertextall|showhovertexthud|showhovertextworld=n|y', '@showself|showselfhead|viewtransparent|viewwireframe=n|y', '@viewnote|viewscript|viewtexture=n|y'],
      comparison: 'confirmed difference',
      wikiComparison: 'The immutable viewer-state query exposes restriction policy with issuer and option details. RLVa supports self visibility, transparent/wireframe controls, strict name exceptions and nametag distance modifiers. Kokua has no effects for those four controls or distance modifiers; its name censor shares name/nametag exceptions and its nametag visibility has no exceptions. Window contents, rendered pixels and user preference overrides are outside this query.',
      profiles: {
        rlv: kokua(['RRInterface::refreshCachedVariable', 'RRInterface::censor', 'RRInterface::add', 'RRInterface::remove'],
          'Inventory, location, maps, names, nearby list, hover text and note/script/texture restrictions are queryable. Name censoring includes optioned shownames rules and shares UUID exceptions from shownames, shownames_sec and shownametags. Nametag hiding uses only unoptioned shownametags; name restrictions also hide nametags with the default settings. Hover text uses exact prim UUID and independent HUD/world/all scopes. showself, showselfhead, viewtransparent, viewwireframe, nametag distance and strict nametag forms remain unsupported.',
          { support: 'enforced', coveredForms: ['Global UI restrictions, removal, clear and session cleanup', 'Name exceptions and exact-prim hover text scopes', 'Immutable per-avatar policy snapshots with issuer/option details'],
            commandForms: [
              ...addNone('showinv', 'showloc', 'showminimap', 'showworldmap', 'shownearby', 'showhovertextall', 'showhovertexthud', 'showhovertextworld', 'viewnote', 'viewscript', 'viewtexture'),
              ...addAny('shownames', 'shownames_sec', 'shownametags', 'showhovertext'),
              ...addUnsupported('showself', 'showselfhead', 'viewtransparent', 'viewwireframe', 'shownametags_sec'),
            ] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'RlvBehaviourHandler<RLV_BHVR_SHOWNAMETAGS>::onCommand', 'RlvActions::canShowName', 'RlvActions::canShowNameTag', 'RlvActions::canShowHoverText'],
          'All listed UI restrictions are queryable. Names and nametags exempt self and UUID exceptions; strict rules or permissive require exceptions from the corresponding issuers. Nametag modifiers choose the minimum distance (empty means zero), with a strict distance boundary. Object hover text is hidden by exact prim UUID or all/HUD/world scope. The query reports restriction policy rather than current window openness, pixel output or persistent user preferences.',
          { support: 'enforced', coveredForms: ['All listed show/view restrictions, removal, clear and session cleanup', 'UUID exceptions, strict issuer scope, self exemptions and nametag distance modifiers', 'Exact-prim hover text scopes and immutable snapshots'],
            commandForms: [
              ...addNone('showinv', 'showloc', 'showminimap', 'showworldmap', 'shownearby', 'showhovertextall', 'showhovertexthud', 'showhovertextworld', 'viewnote', 'viewscript', 'viewtexture', 'showself', 'showselfhead', 'viewtransparent', 'viewwireframe'),
              ...addAny('shownames', 'shownames_sec', 'shownametags', 'shownametags_sec', 'showhovertext'),
            ] }),
      },
      tests: withTests('packages/vitest/test/rlv-viewstate.test.ts'),
    },
    {
      id: 'viewer-render', forms: ['@setcam_textures|camtextures[:<uuid>]=n|y', '@setoverlay|setoverlay_touch=n|y', '@setoverlay_alpha|texture|tint[:<value>]=force', '@setsphere=n|y', '@setsphere_mode|origin|color|distmin|distmax|distextend|param|tween|valuemin|valuemax[:<value>]=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Render configuration is exposed through the viewer-state query. Texture aliases share Firestorm state; Kokua retains both wire names. Firestorm overlays are issuer-local and selected by object hierarchy. Firestorm spheres are independent (at most six); Kokua combines spheres by mode and retains parameter restrictions, including force aliases. Tween parameters describe configured targets; pixel rendering and animation are outside this query.',
      profiles: {
        rlv: kokua(['RRInterface::refreshCachedVariable', 'RRInterface::updateSetsphere', 'RRInterface::force', 'RRInterface::remove'],
          'Texture replacement uses the last changed texture rule, including removals. Sphere parameters are retained as restrictions, can precede activation, and are removed with setsphere. Spheres combine by mode: minimum distances, origin, extension and tween, maximum values, multiplied blend RGB, maximum kernel size or component-wise maxima. Negative numeric parameters clamp to zero. Overlay and sphere color commands remain unsupported.',
          { support: 'enforced', coveredForms: ['Texture restrictions and aliases', 'Sphere activation, retained parameter add/remove and force aliases', 'Mode aggregation, clear and session cleanup'],
            commandForms: [
              ...addAny('setcam_textures', 'camtextures', 'setsphere'),
              ...addAndForce(...['mode', 'origin', 'distmin', 'distmax', 'distextend', 'param', 'tween', 'valuemin', 'valuemax'].map(f => `setsphere_${f}`)),
              ...addUnsupported('setoverlay', 'setoverlay_touch'),
              ...cmdForms('force', 'any', ['setsphere_color'], 'unsupported'),
            ] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'RlvBehaviourInfo::processModifier', 'RlvBehaviourHandler<RLV_BHVR_SETOVERLAY>::onCommand', 'RlvBehaviourHandler<RLV_BHVR_SETSPHERE>::onCommand', 'RlvOverlayEffect', 'RlvSphereEffect'],
          'Texture restrictions select the first retained modifier. An unoptioned rule inserts the viewer default texture with the same insertion priority as an explicit UUID. Overlays expose alpha, texture, tint and per-issuer touch blocking; one object hierarchy is enabled at a time. Spheres expose per-issuer mode, origin, color/param, distance, extension, values and tween targets. Local modifiers require that issuer to hold the base behaviour; an empty modifier restores its default. Removal, clear and session cleanup release local parameters. At most six sphere issuers are accepted.',
          { support: 'enforced', coveredForms: ['Texture UUID restrictions and canonical alias', 'Overlay activation, local alpha/texture/tint and touch state', 'Six independent spheres with typed local modifiers and default restoration'],
            commandForms: [
              ...addAny('setcam_textures', 'camtextures'),
              ...addNone('setoverlay', 'setoverlay_touch', 'setsphere'),
              ...forceAny('setoverlay_alpha', 'setoverlay_texture', 'setoverlay_tint', 'setsphere_mode', 'setsphere_origin', 'setsphere_color', 'setsphere_distmin', 'setsphere_distmax', 'setsphere_distextend', 'setsphere_param', 'setsphere_tween', 'setsphere_valuemin', 'setsphere_valuemax'),
            ] }),
      },
      tests: withTests('packages/vitest/test/rlv-viewstate-camera.test.ts'),
    },
    {
      id: 'movement', forms: ['@fly=n|y', '@jump=n|y', '@alwaysrun=n|y', '@temprun=n|y', '@fly[:true|false|0|1]=force', '@adjustheight:<centimetres|reference;scalar[;offset]>=force'],
      comparison: 'confirmed difference',
      wikiComparison: 'Flight locks stop flight immediately. Run locks clear current modes and constrain new user inputs. Either run mode sets AGENT_ALWAYS_RUN; clearing the last active mode clears it. RLVa supports jump locks and forced flight with an issuing-prim exception; Kokua does not. Hover adjustment changes viewer offset without translating simulator position.',
      profiles: {
        rlv: kokua(['RRInterface::add', 'RRInterface::force', 'refreshCachedVariable', 'agent_handle_doubletap_run', 'LLWorldAlwaysRun::handleEvent'],
          'Fly stops flight and blocks takeoff. Temprun clears running and always-run together; alwaysrun clears both when always-run is active. Each new issuer fly lock stops flight. Jump and forced flight are unsupported. Adjustheight uses integer-prefix centimetres or float-prefix reference/scalar/offset with a nonzero scalar; zero scalar retains the centimetre fallback. Offset clamps to [-2,2]. Relative forms require explicit pelvisToFoot geometry.',
          { commandForms: [...addNone('fly', 'alwaysrun', 'temprun'), ...forceAny('adjustheight')],
            support: 'enforced', coveredForms: ['Movement input outcomes, immediate mode clearing, removal and clear without restoring modes', 'Centimetre and relative hover forces with explicit skeleton distance', 'Unsupported jump and fly force outcomes'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvForceHandler<RLV_BHVR_FLY>::onCommand', 'RlvCommandOptionAdjustHeight', 'RlvUIEnabler::onToggleMovement', 'RlvActions::canJump', 'LLAgent::setAlwaysRun', 'LLAgent::setTempRun'],
          'Fly stops flight and blocks takeoff. Jump blocks upward input only while not flying. Alwaysrun and temprun clear and block their separate modes. Movement behaviour toggles recheck all three modes. Force fly defaults true, accepts bool names and 0/1 integer prefixes, exempts only its issuing prim, and refuses seated takeoff. Adjustheight accepts one to three numeric-prefix fields, clamps to [-2,2], and refuses disabled hover support; nonzero relative scalars require explicit pelvisToFoot geometry. Jump input does not simulate physics.',
          { commandForms: [...addNone('fly', 'jump', 'alwaysrun', 'temprun'), ...forceAny('fly', 'adjustheight')],
            support: 'enforced', coveredForms: ['Movement inputs, forced flight and deciding restriction snapshots', 'Independent run modes and immediate flight clearing', 'Hover offset forces with explicit skeleton distance and hover support'] }),
      }, tests: withTests('packages/vitest/test/rlv-movement.test.ts'),
    },
    {
      id: 'allowidle', forms: ['@allowidle=n|y'], comparison: 'confirmed difference',
      wikiComparison: 'RLVa substitutes a thirty-minute automatic-away threshold and preserves away state when its animation ends. The viewer state query exposes this policy without simulating idle timers or changing AGENT_AWAY.',
      profiles: {
        rlv: kokua(['RRInterface::add'], 'Allowidle has no handler. Wire rules remain inspectably unsupported and do not affect away state.'),
        rlva: firestorm('llappviewer.cpp', ['idle_afk_check', 'LLAgent::onAnimStop', 'RlvBehaviourDictionary::RlvBehaviourDictionary'],
          'The no-option rule sets idleTimeoutSeconds to 1800 and preserveAwayOnAnimationEnd to true in the viewer state query. Removing it restores the configured viewer policy, represented by a null timeout. Simulator away state is unchanged.',
          { commandForms: addNone('allowidle'), support: 'enforced', coveredForms: ['No-option add/remove and clear', 'Thirty-minute timeout and away-animation policy query'] }),
      }, tests: withTests('packages/vitest/test/rlv-movement.test.ts'),
    },
    {
      id: 'discovery', forms: ['@getcommand[:<behaviour>[;<type>[;<separator>]]]=<channel>'],
      comparison: 'confirmed difference', wikiComparison: 'No getcommand section in the wiki. RLVa implements it; Kokua has no named query branch and falls through to ordinary parameter dispatch.',
      profiles: {
        rlv: kokua(['RRInterface::reallyHandleCommand'], 'No getcommand query branch. Numeric reply parameter reaches fallback and returns false, rather than an empty successful query.'),
        rlva: firestorm('rlvhandler.cpp', ['RlvReplyHandler<RLV_BHVR_GETCOMMAND>::onCommand'],
          'Enumerates implemented command forms in the order of RLVa\'s behaviour dictionary with substring filtering and any/add/force/reply types. Environment and debug settings and overlay and sphere modifiers are outside the dictionary and are not listed. State-only restrictions are discoverable with their depth exposed in metadata; unsupported forms are excluded. Omitted separator is semicolon; an explicit empty separator joins names directly. Invalid types deliver one empty reply and an invalid-option outcome. Reply transport truncates once at 1023 UTF-8 bytes.',
          { support: 'enforced', commandForms: replyForms('getcommand'),
            coveredForms: ['getcommand on valid positive reply channels', 'Substring filter, omitted/any/add/force/reply type, omitted/empty/custom separator, ignored extra fields', 'Implemented form metadata and distinguishable unsupported outcomes without synthetic acknowledgements'] }),
      },
      tests: withTests('packages/vitest/test/rlv-getcommand.test.ts'),
    },
    {
      id: 'notifications', forms: ['@notify:<channel>[;<filter>]=n|add', '@notify:<channel>[;<filter>]=y|rem'],
      comparison: 'confirmed difference', wikiComparison: 'Wiki describes rule notifications. Alias preservation and clear event sequences require implementation-specific expectations.',
      profiles: {
        rlv: kokua(['RRInterface::notify', 'RRInterface::add', 'RRInterface::remove', 'RRInterface::clear'], 'Notifications normalize aliases to n/y, suppress duplicate adds and report absent removes; clear reports itself before individual removals, including collection.',
          { support: 'enforced', commandForms: addAny('notify'),
            coveredForms: ['Emitter-scoped registrations, exact wire removals, duplicate suppression, substring filters and ordered avatar-origin delivery', 'Restriction commands and clear, script reset/removal persistence and missing-emitter collection; inventory offer notices included; avatar action notices excluded', 'Profile-specific channel and separator policies; invalid forms remain inspectable'] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourNotifyHandler::onCommand', 'RlvBehaviourNotifyHandler::sendNotification'], 'Notifications preserve aliases, with duplicate adds using the first stored alias. Failed external add/remove commands notify; clear reports after removing registrations, and collection reports clear without individual removals.',
          { support: 'enforced', commandForms: addAny('notify'),
            coveredForms: ['Emitter-scoped registrations, exact wire removals, duplicate suppression, substring filters and ordered avatar-origin delivery', 'Restriction commands and clear, script reset/removal persistence and missing-emitter collection; inventory offer notices included; avatar action notices excluded', 'Profile-specific channel and separator policies; invalid forms remain inspectable'] }),
      },
      tests: withTests('packages/vitest/test/rlv-notify.test.ts', 'packages/vitest/test/rlv-offers.test.ts'),
    },
    {
      id: 'environment', forms: ['@setenv=n|add|y|rem', '@setenv_<setting>:<value>=force', '@getenv_<setting>=<channel>'],
      comparison: 'confirmed difference',
      wikiComparison: 'Both profiles expose sky settings and issuer-scoped environment locks. Numeric parsing, vector separators, legacy aliases, sun angles, gamma and daytime replies follow the selected profile. Presets and daycycle samples use explicit per-avatar fixtures.',
      profiles: {
        rlv: kokua(['RRInterface::forceEnvironment', 'RRInterface::getEnvironment', 'RRInterface::force'],
          'Other issuers setenv locks prevent changes; the issuer can force its own environment, temporarily removing and reapplying its lock with notifications. Lock adds enable atmosphere shaders. Kokua noSetEnv ignores lock adds and force commands. Numeric prefixes and malformed-to-zero conversion are accepted, with slash or semicolon vector input and six-significant-digit semicolon replies. Haze density scales by four; cloud scrolling offsets by ten. Gamma maps the legacy range and clamps at twenty. Legacy sun angles retain paired setter inputs and return both live angles. Daytime freezes the sky without advancing time; a negative value or reset restores shared settings. Asset and preset queries return the last named preset, cleared by individual edits. Named presets resolve in the inventory environment fixture.',
          { support: 'enforced', commandForms: environmentCommandForms('rlv'),
            coveredForms: ['Environment lock, no-option add/remove and clear', 'Scalar, vector, texture, legacy component and intensity force/query forms', 'Preset and asset selection, reset, daytime, finite numeric inputs, profile parsing and reply formatting'] }),
        rlva: firestorm('rlvenvironment.cpp', ['RlvEnvironment::RlvEnvironment', 'RlvEnvironment::onHandleCommand', 'RlvEnvironment::handleLegacySetFn'],
          'Other issuers setenv locks prevent changes; the issuer can force its own environment. rlvaNoSetEnv disables lock add/remove separately. Scalar numeric prefixes and slash vectors are accepted, with six-decimal slash replies. Legacy aliases include color components and intensity. Sun and moon elevations clamp to a quarter circle. Daytime accepts zero through one using supplied daycycle sky samples, or minus one to restore shared settings; replies distinguish fixed sky (two) from shared/daycycle (minus one). Asset UUIDs and library sky/daycycle names select environment fixtures. Preset, asset and daycycle query forms and Kokua-only aliases are unsupported.',
          { support: 'enforced', commandForms: environmentCommandForms('rlva'),
            coveredForms: ['Environment lock, disabled-lock fixture, no-option add/remove and clear', 'Scalar, vector, texture, legacy component and intensity force/query forms', 'Asset and library preset/daycycle selection, daytime samples, finite numeric inputs, parsing and reply formatting'] }),
      }, tests: withTests('packages/vitest/test/rlv-environment.test.ts'),
    },
    {
      id: 'blacklist', forms: ['@versionnumbl=<channel>', '@getblacklist[:<filter>]=<channel>', 'Kokua blacklisted add and force; RLVa disabled setenv add/remove'],
      comparison: 'version/setting dependent',
      wikiComparison: 'Kokua supports the wiki blacklist queries, comma composition and substring filters. RLVa has neither query and uses a separate dictionary setting to disable setenv add/remove.',
      profiles: {
        rlv: kokua(['RRInterface::getVersionNum', 'RRInterface::getBlacklist', 'RRInterface::isBlacklisted', 'RRInterface::add', 'RRInterface::force'],
          'versionnumbl appends the configured comma-separated blacklist to 2093500; getblacklist preserves entry order and filters by substring. Blacklisted adds notify with =n before succeeding without state; notify is exempt. Force entries use %f and succeed without effects or notifications. Removes remain available. Unsupported effects retain diagnostics.',
          { support: 'enforced', commandForms: replyForms('versionnumbl', 'getblacklist'),
            coveredForms: ['Empty/nonempty blacklist, duplicate entries, substring filtering and version composition', 'Per-avatar ignored add/force with notifications and unsupported diagnostics'] }),
        rlva: firestorm('rlvhelper.cpp', ['RlvBehaviourDictionary::RlvBehaviourDictionary', 'RlvCommand::isBlocked', 'RlvHandler::processCommand'],
          'versionnumbl and getblacklist are absent from the dictionary. rlvaNoSetEnv disables setenv add/remove with failed-disabled before notifications and state updates. Kokua blacklist entries have no effect. Environment force and query forms follow the environment contract.',
          { commandForms: [], coveredForms: ['Absent blacklist queries and separate disabled-command outcome; disabled lock commands do not establish restriction state'] }),
      },
      tests: withTests('packages/vitest/test/rlv-blacklist.test.ts'),
    },
    {
      id: 'viewer-session', forms: ['Startup command retention and ready-state release', 'Viewer session reset', 'Issuer lookup, detach and orphan collection'],
      comparison: 'confirmed difference',
      wikiComparison: 'Wiki warns that version replies can be delayed during login and restrictions do not persist across sessions. Startup phases and orphan collection use profile-specific schedules.',
      profiles: {
        rlv: kokua(['LLAppViewer::mainLoop', 'garbage_collector_cnt', 'gNextGarbageCollection', 'gFrameTimeForStateStarted', 'RRInterface::garbageCollector', 'RRInterface::fireCommands'],
          'Startup retains commands in wire order; version requests bypass retention unless doNotQueueVersionRequests is false. Explicit readiness releases retained work. Time-based maintenance uses configurable additions to its initial 5-second wait and later 2-second interval; defaults produce 10-second delays. useNewGarbageCollectionTiming=false selects a counter starting at -100: the first pass is frame 200, then every eligible frame because the counter never resets. Frames advance at garbageCollectionFramesPerSecond (default 60), only while ready and not recovering attachments, including with no issuers. This mode ignores time and visibility settings. Time mode optionally waits for the avatar to de-cloud: garbageCollectionIgnoreFirstFullyVisible=false gates the initial wait until firstFullyVisibleAt plus a configurable delay (default 15000 ms), or a readiness-relative timeout (default 45000 ms), whichever is earlier. Missing firstFullyVisibleAt means still clouded. Visibility and first-collection strict deadlines run on the next virtual frame. Missing issuers, including detached and never-resolved prims, lose rules and registrations on the next maintenance pass. Pending attachment recovery pauses collection and retains commands as described by attachment-recovery. Reset silently clears rules, retained commands and undelivered viewer replies.',
          { file: 'llappviewer.cpp', support: 'enforced', commandForms: [],
            coveredForms: ['Ready/not-ready fixtures and startup version-query setting', 'Time-based maintenance with initial and interval additions, optional de-cloud delay and timeout', 'Legacy frame counter with configurable virtual frame rate and readiness/recovery pauses', 'Session reset, object-list membership and orphan notifications; locked-attachment recovery uses the attachment-recovery contract'] }),
        rlva: firestorm('rlvhandler.cpp', ['RlvHandler::processCommand', 'RlvHandler::processRetainedCommands', 'RlvHandler::onIdleStartup', 'RlvHandler::onGC', 'RlvHandler::onDetach'],
          'Startup retains commands in wire order. From misc startup, version, versionnew and versionnum query groups flush every 2 seconds in that order. Full readiness releases remaining commands. A 30-second collector starts with the first restriction and stops on an empty collection pass; known missing issuers expire on the next pass and never-resolved issuers after more than 20 misses. Completed detach clears known attachment rules and registrations immediately. Reset silently clears rules, retained commands and undelivered viewer replies. Object-list membership is independent of range and region changes.',
          { support: 'enforced', commandForms: [],
            coveredForms: ['Ready/not-ready and misc startup phases with ordered version flushing', 'Known versus never-resolved issuer collection and immediate completed-detach cleanup', 'Session reset and orphan notifications; locked-attachment recovery uses the attachment-recovery contract'] }),
      },
      tests: withTests('packages/vitest/test/rlv-session.test.ts', 'packages/vitest/test/rlv-kokua-collection.test.ts'),
    },
  ],
}
