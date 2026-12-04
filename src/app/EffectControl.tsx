import type { MoshEffect } from '../mosh/datamosh'
import DetentedSlider from './DetentedSlider'
import { effectAriaValueText, effectControlDescription, effectValueText, getEffectControl } from './effectControls'

interface Props {
  effect: MoshEffect
  value: number
  onChange: (value: number) => void
  disabled?: boolean
}

export default function EffectControl({ effect, value, onChange, disabled }: Props) {
  const control = getEffectControl(effect)
  if (!control) return null
  return <DetentedSlider {...control} demoEffect={effect} value={value} valueText={effectValueText(effect, value)} ariaValueText={effectAriaValueText(effect, value)} description={effectControlDescription(effect, value)} onChange={onChange} disabled={disabled} />
}
