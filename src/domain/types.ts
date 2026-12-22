export type Role = 'owner' | 'dispatcher' | 'technician'
export type JobStatus = 'open' | 'en_route' | 'in_progress' | 'done' | 'cancelled'
export type TicketStatus = 'open' | 'waiting' | 'closed'

export interface Me {
  id: string
  name: string
  email: string
  role: Role
  tenantName: string
  timezone: string
}
export interface CrewMember {
  id: string
  name: string
}
export interface JobCard {
  id: string
  number: number
  title: string
  status: JobStatus
  urgent: boolean
  durationMinutes: number
  version: number
  customerName: string
  address: string
  techId: string | null
  startsAt: string | null
  endsAt: string | null
  openTickets: number
}
export interface Board {
  date: string
  timezone: string
  crew: CrewMember[]
  booked: JobCard[]
  waiting: JobCard[]
}
export interface TicketMessage {
  id: string
  author: string
  body: string
  createdAt: string
}
export interface Ticket {
  id: string
  subject: string
  status: TicketStatus
  createdAt: string
  messages: TicketMessage[]
}
export interface JobDetail extends JobCard {
  notes: string
  phone: string
  techName: string | null
  tickets: Ticket[]
}
export interface TicketRow {
  id: string
  subject: string
  status: TicketStatus
  createdAt: string
  jobId: string
  jobNumber: number
  jobTitle: string
  customerName: string
  messages: number
  lastMessage: string | null
}
export interface Customer {
  id: string
  name: string
  phone: string
  address: string
}
export interface Member extends CrewMember {
  email: string
  role: Role
  active: boolean
}
export interface Invite {
  id: string
  email: string
  role: Role
  expiresAt: string
}
export interface Usage {
  planId: string
  members: number
  maxMembers: number
  jobs: number
  maxJobs: number
}
export interface Crew {
  members: Member[]
  invites: Invite[]
  usage: Usage | null
}
export interface Plan {
  id: string
  name: string
  priceCents: number
  maxMembers: number
  maxJobsPerMonth: number
}
export interface Subscription {
  planId: string
  status: string
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  hasSubscription: boolean
}
export interface StripeEventRow {
  id: string
  type: string
  receivedAt: string
}
export interface Billing {
  subscription: Subscription
  plans: Plan[]
  usage: Usage
  events: StripeEventRow[]
  gateway: 'stripe' | 'simulated'
}
