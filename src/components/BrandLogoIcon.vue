<script setup lang="ts">
import { useId } from 'vue';

const uid = useId();
const gradBlueOuter = `brand-blue-outer-${uid}`;
const gradBlueInner = `brand-blue-inner-${uid}`;
const gradGreenInner = `brand-green-inner-${uid}`;
const gradGreenMid = `brand-green-mid-${uid}`;
const gradGreenOuter = `brand-green-outer-${uid}`;
</script>

<template>
  <svg
    viewBox="0 0 100 100"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-label="科能达图标"
  >
    <defs>
      <linearGradient :id="gradBlueOuter" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#00b0f0" />
        <stop offset="55%" stop-color="#028ad7" />
        <stop offset="100%" stop-color="#0260b2" />
      </linearGradient>
      <linearGradient :id="gradBlueInner" x1="10%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#2c6eb8" />
        <stop offset="52%" stop-color="#0c78be" />
        <stop offset="100%" stop-color="#0252a3" />
      </linearGradient>
      <linearGradient :id="gradGreenInner" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#11a856" />
        <stop offset="52%" stop-color="#58b77e" />
        <stop offset="100%" stop-color="#76c086" />
      </linearGradient>
      <linearGradient :id="gradGreenMid" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#03a678" />
        <stop offset="55%" stop-color="#4db390" />
        <stop offset="100%" stop-color="#69b898" />
      </linearGradient>
      <linearGradient :id="gradGreenOuter" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#049b8c" />
        <stop offset="55%" stop-color="#3eb09c" />
        <stop offset="100%" stop-color="#65b7a1" />
      </linearGradient>
    </defs>

    <!-- 左侧蓝色三条弧形条带 + 底部深橄榄色弧月 -->
    <path
      d="M 16.2 20.2 A 46 46 0 0 0 9.6 71.3 C 5.0 54.0 8.5 36.0 20.8 24.1 L 16.2 20.2 Z"
      :fill="`url(#${gradBlueOuter})`"
    />
    <path
      d="M 25.7 28.4 C 9.5 44.5 5.0 69.5 27.3 89.7 C 15.5 72.0 16.2 49.0 30.9 33.7 L 25.7 28.4 Z"
      :fill="`url(#${gradBlueOuter})`"
    />
    <path
      d="M 34.9 38.0 C 17.5 57.0 17.2 82.0 46.2 95.8 C 28.2 80.5 29.5 60.5 42.1 44.9 L 34.9 38.0 Z"
      :fill="`url(#${gradBlueInner})`"
    />
    <path
      d="M 40.0 86.8 Q 57.5 91.2 79.9 84.5 A 46 46 0 0 1 48.2 95.9 Q 44.0 91.8 40.0 86.8 Z"
      fill="#493404"
    />

    <!-- 右侧绿色三条弧形条带 + 顶部深青色弧月（180°中心对称） -->
    <g transform="rotate(180 50 50)">
      <path
        d="M 16.2 20.2 A 46 46 0 0 0 9.6 71.3 C 5.0 54.0 8.5 36.0 20.8 24.1 L 16.2 20.2 Z"
        :fill="`url(#${gradGreenOuter})`"
      />
      <path
        d="M 25.7 28.4 C 9.5 44.5 5.0 69.5 27.3 89.7 C 15.5 72.0 16.2 49.0 30.9 33.7 L 25.7 28.4 Z"
        :fill="`url(#${gradGreenMid})`"
      />
      <path
        d="M 34.9 38.0 C 17.5 57.0 17.2 82.0 46.2 95.8 C 28.2 80.5 29.5 60.5 42.1 44.9 L 34.9 38.0 Z"
        :fill="`url(#${gradGreenInner})`"
      />
      <path
        d="M 40.0 86.8 Q 57.5 91.2 79.9 84.5 A 46 46 0 0 1 48.2 95.9 Q 44.0 91.8 40.0 86.8 Z"
        fill="#033438"
      />
    </g>
  </svg>
</template>
