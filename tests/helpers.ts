import Stripe from 'stripe'
import type { PGlite } from '@electric-sql/pglite'
import { openPglite } from '../src/server/pglite-node.ts'
import { toAppError } from '../src/domain/errors.ts'
import { LocalStripe } from '../src/domain/local-stripe.ts'
import { runOp, type Ctx, type OpInput, type OpName, type OpOutput } from '../src/domain/ops.ts'
import { createSession } from '../src/domain/sessions.ts'
import type { Db } from '../src/domain/db.ts'

export const SECRET = 'whsec_test_only'

export interface Actor extends Ctx {
  call<K extends OpName>(name: K, input: OpInput<K>): Promise<OpOutput<K>>
}

export interface World {
  pg: PGlite
  db: Db
  gateway: LocalStripe
  as(email: string): Promise<Actor>
  close(): Promise<void>
}

export function actor(db: Db, gateway: LocalStripe, sessionHash: string): Actor {
  const ctx: Ctx = { db, gateway, sessionHash }
  const call = async (name: OpName, input: unknown) => {
    try {
      return await runOp(ctx, name, input)
    } catch (error) {
      throw toAppError(error) // the same translation the API route does
    }
  }
  return { ...ctx, call: call as Actor['call'] }
}

export async function openWorld(now?: number): Promise<World> {
  const { pg, db } = await openPglite({ passwordHash: 'not-a-hash', now })
  const gateway = new LocalStripe(db, Stripe.webhooks, SECRET)
  return {
    pg,
    db,
    gateway,
    as: async (email) => {
      const { hash } = await db.system(async (tx) => {
        const [user] = await tx.query<{ id: string }>('select id from users where email = $1', [email])
        if (!user) throw new Error(`no user ${email}`)
        return createSession(tx, user.id)
      })
      return actor(db, gateway, hash)
    },
    close: () => pg.close(),
  }
}

export const HELEN = 'helen@northside.example' // owner, Northside
export const THEO = 'theo@northside.example' // dispatcher, Northside
export const DANA = 'dana@northside.example' // technician, Northside
export const IMOGEN = 'imogen@harborlane.example' // owner, Harbor Lane
export const CALLUM = 'callum@harborlane.example' // dispatcher, Harbor Lane
