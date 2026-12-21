import timeSource from '../../../examples/repair/timecode.ts?raw'
import timeTest from '../../../examples/repair/timecode.test.ts?raw'
import labelChoices from '../../../examples/repair/labels/choices.test.ts?raw'
import labelsSource from '../../../examples/repair/labels/labels.ts?raw'
import labelsTest from '../../../examples/repair/labels/labels.test.ts?raw'
import tariffSource from '../../../examples/repair/tariff/tariff.ts?raw'
import tariffTest from '../../../examples/repair/tariff/tariff.test.ts?raw'
import initialsSource from '../../../examples/repair/initials/initials.ts?raw'
import initialsTest from '../../../examples/repair/initials/initials.test.ts?raw'
import filenameChoice from '../../../examples/repair/filenames/choices.test.ts?raw'
import filenameSource from '../../../examples/repair/filenames/filenames.ts?raw'
import filenameTest from '../../../examples/repair/filenames/filenames.test.ts?raw'
import boundsSource from '../../../examples/repair/bounds/bounds.ts?raw'
import boundsTest from '../../../examples/repair/bounds/bounds.test.ts?raw'

export const repairSamples={
  timecode:{target:'timecode.ts',source:timeSource,test_name:'timecode.test.ts',test:timeTest},
  labels:{target:'labels.ts',source:labelsSource,test_name:'labels.test.ts',test:labelsTest},
  tariff:{target:'tariff.ts',source:tariffSource,test_name:'tariff.test.ts',test:tariffTest},
  initials:{target:'initials.ts',source:initialsSource,test_name:'initials.test.ts',test:initialsTest},
  filenames:{target:'filenames.ts',source:filenameSource,test_name:'filenames.test.ts',test:filenameTest},
  bounds:{target:'bounds.ts',source:boundsSource,test_name:'bounds.test.ts',test:boundsTest},
} as const
export type RepairSample=keyof typeof repairSamples

export const labelPractice={...repairSamples.labels,test_name:'choices.test.ts',test:labelChoices} as const
export const filenamePractice={...repairSamples.filenames,test_name:'choices.test.ts',test:filenameChoice} as const
