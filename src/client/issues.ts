export interface Story {
  id: string
  eventId?: string
  changeIds?: string[]
  topic: string
  title: string
  label?: string
  intro: string
  linkIn?: string
  details: string[]
  note?: string
  sources: ({ title: string; publisher: string; href?: string; restricted?: boolean } & import('../sources.ts').EvidenceNote)[]
  questions: [string, string]
  previousId?: string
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
