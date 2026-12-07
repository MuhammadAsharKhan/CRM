import { Calendar, FileText, Mail, MessageSquare, Phone, Plus, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'

import type { Activity } from '../../shared/types'

/** Shared by the overview feed and the record timelines. */
export const activityIcon: Record<Activity['kind'], ReactNode> = {
  note: <MessageSquare />,
  call: <Phone />,
  email: <Mail />,
  meeting: <Calendar />,
  stage: <Sparkles />,
  file: <FileText />,
  created: <Plus />,
}
