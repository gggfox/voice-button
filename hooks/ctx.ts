import type { Hook } from 'claude-code'

export type Ctx = Parameters<Hook<'turn.complete'>>[0]
