<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import { getComponentLiveNumericValue, formatTruncatedNumber, getComponentPointQuality, isBadCommQuality } from '../../utils/scadaResolver';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
  previewMode?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false
});

// 1. Static/Style properties (computed only when component style or customProps changes)
const staticStyle = computed(() => {
  const { style, customProps } = props.component;

  // Decimals precision & Trailing Zeros
  const decimals = typeof style?.decimals === 'number' 
    ? style.decimals 
    : (typeof customProps?.decimals === 'number' ? customProps.decimals : 2);
  const clampedDecimals = Math.max(0, Math.min(6, decimals));

  // Strip trailing zeros: true by default or explicitly configured
  const trimZeros = style?.trimZeros !== undefined 
    ? Boolean(style.trimZeros) 
    : (customProps?.trimZeros !== undefined ? Boolean(customProps.trimZeros) : true);

  // Text color (strictly font color)
  const textColor = style?.textColor || style?.color || customProps?.textColor || customProps?.color || '#00f2ff';

  // Background color (strictly separate from textColor!)
  const rawFill = style?.bgColor !== undefined 
    ? style.bgColor 
    : (customProps?.bgColor !== undefined 
      ? customProps.bgColor 
      : (style?.fill && style?.fill !== 'transparent' && style?.fill !== textColor ? style.fill : 'transparent'));
  const bgColor = rawFill && rawFill !== 'transparent' ? rawFill : 'transparent';

  // Border
  const strokeColor = style?.stroke && style.stroke !== 'transparent' 
    ? style.stroke 
    : (customProps?.borderColor && customProps.borderColor !== 'transparent' ? customProps.borderColor : '');
  
  const strokeWidth = typeof style?.strokeWidth === 'number' 
    ? style.strokeWidth 
    : (typeof customProps?.borderWidth === 'number' ? customProps.borderWidth : (strokeColor ? 1 : 0));
  
  const hasBorder = Boolean(strokeColor && strokeColor !== 'transparent' && strokeWidth > 0);

  // Fixed font size and styling
  const fontSize = style?.fontSize ? `${style.fontSize}px` : '25px';
  const fontWeight = style?.fontWeight || 'bold';
  const textAlign = style?.textAlign || 'center';

  return {
    decimals: clampedDecimals,
    trimZeros,
    textColor,
    bgColor,
    fontSize,
    fontWeight,
    textAlign
  };
});

// 2. High-speed direct numeric formatting (Instant O(1) hash lookup, Direct Truncation without rounding)
const formattedValue = computed(() => {
  const num = getComponentLiveNumericValue(props.component, props.datasets, 0.0, props.previewMode);
  return formatTruncatedNumber(num, staticStyle.value.decimals, staticStyle.value.trimZeros);
});

// 3. 测点通讯质量状态检查 (1:无效/2:坏数据/3:封锁/4:工况退出 表示通讯质量差，字体显示灰色 #94a3b8；其余保持正常配置色)
const pointQuality = computed(() => {
  return getComponentPointQuality(props.component, props.previewMode);
});

const effectiveTextColor = computed(() => {
  if (props.previewMode && isBadCommQuality(pointQuality.value)) {
    return '#94a3b8';
  }
  return staticStyle.value.textColor;
});

// 4. Telemetry Font Size (严格遵循顶部/属性面板设定的字号，拖动组件框大小时绝不改变数字大小)
const dynamicFontSize = computed(() => {
  const fs = props.component.style?.fontSize ?? props.component.customProps?.fontSize;
  if (typeof fs === 'number' && fs > 0) {
    return `${fs}px`;
  }
  return '25px';
});
</script>

<template>
  <div 
    class="w-full h-full flex items-center p-0 m-0 select-none overflow-hidden leading-none relative box-border"
    :class="{
      'justify-start': staticStyle.textAlign === 'left',
      'justify-center': staticStyle.textAlign === 'center',
      'justify-end': staticStyle.textAlign === 'right'
    }"
    :style="{
      backgroundColor: staticStyle.bgColor
    }"
  >
    <!-- 纯净数码数字，无数字边框，顶满组件抓手框 -->
    <span
      class="font-mono font-bold leading-none tracking-tight p-0 m-0 block whitespace-nowrap overflow-hidden select-none"
      :style="{
        color: effectiveTextColor,
        fontSize: dynamicFontSize,
        fontWeight: staticStyle.fontWeight,
        textAlign: staticStyle.textAlign as any,
        fontFamily: `var(--scada-mono-family), 'JetBrains Mono', Consolas, monospace`,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1
      }"
    >
      {{ formattedValue }}
    </span>
  </div>
</template>

