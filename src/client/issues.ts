export type Cover = 'moon' | 'chip' | 'marsh' | 'city' | 'books' | 'peaks'
export interface Story {
  id: string
  eventId?: string
  changeId?: string
  changeIds?: string[]
  topic: string
  title: string
  label: string
  intro: string
  chat: {
    linkIn?: string
    opener: string
    follow: string
    details: string[]
  }
  paragraphs: string[]
  note?: string
  cover: Cover
  sources: ({ title: string; publisher: string; href?: string; restricted?: boolean } & import('../sources.ts').EvidenceNote)[]
  questions: [string, string]
  link?: { id: string; label: string }
  update?: string
  correction?: string
}

export interface Issue {
  slotId?: string
  id: string
  edition: string
  date: string
  day: string
  greeting?: string
  minutes: number
  stories: Story[]
}
