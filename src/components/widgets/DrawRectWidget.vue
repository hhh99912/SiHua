<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
}

const props = defineProps<Props>();

const rectStyle = computed(() => {
  const { style } = props.component;
  const stroke = style?.stroke || '#00f2ff';
  const strokeWidth = style?.strokeWidth !== undefined ? style.strokeWidth : 2;
  const fill = style?.fill || 'transparent';
  const fillOpacity = style?.fillOpacity !== undefined ? style.fillOpacity : 0.2;
  const lineStyle = style?.lineStyle || 'solid';
  const borderRadius = style?.borderRadius ?? 0;

  const bg = (() => {
    if (!fill || fill === 'transparent') return 'transparent';
    const op = Math.max(0, Math.min(1, Number(fillOpacity)));
    if (op <= 0) return 'transparent';
    if (op >= 1) return fill;
    if (fill.startsWith('#')) {
      let hex = fill.slice(1);
      if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
      if (hex.length === 6) {
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${op.toFixed(2)})`;
      }
    }
    return fill;
  })();

  return {
    backgroundColor: bg,
    borderColor: stroke && stroke !== 'transparent' ? stroke : 'transparent',
    borderWidth: `${strokeWidth}px`,
    borderStyle: strokeWidth > 0 && stroke && stroke !== 'transparent' ? lineStyle : 'none',
    borderRadius: `${borderRadius}px`
  };
});
</script>

<template>
  <div 
    class="w-full h-full box-border select-none pointer-events-none"
    :style="{
      backgroundColor: rectStyle.backgroundColor,
      borderColor: rectStyle.borderColor,
      borderWidth: rectStyle.borderWidth,
      borderStyle: rectStyle.borderStyle,
      borderRadius: rectStyle.borderRadius,
      boxSizing: 'border-box',
      contain: 'strict'
    }"
  />
</template>
