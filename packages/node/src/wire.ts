// The parts of the protocol a node needs, in one place: the envelope and its codecs from @fractonica/protocol, none of
// which touches a Node builtin or Zod.
export { boardHash, CLS, type Envelope, EXT, extTlv, type ExtTlv, extValue, FLAG, fnv1a32, type Header } from '@fractonica/protocol/wire';
export {
  ADDR,
  decodeEnvelope,
  decodeMember,
  decodeMsgMsg,
  decodeNetWelcome,
  decodeNodeSetAliasArgs,
  decodePresencePing,
  decodeTimeSyncReq,
  encodeDescriptor,
  encodeEnvelope,
  encodeMember,
  encodeNodeDescribeResult,
  encodePresenceBye,
  encodePresenceHeartbeat,
  encodePresenceHello,
  encodePresencePong,
  encodeTimeSyncRes,
  encodeTraits,
  findCap,
  KIND,
  type NetWelcome,
  PORT,
  STATUS,
} from '@fractonica/protocol/gen';
