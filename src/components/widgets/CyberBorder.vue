<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent } from '../../types';
import { withAlpha } from '../../utils/color';

interface Props {
  component: ScreenComponent;
  previewMode?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false
});

const hitStripClass = computed(() => {
  if (props.previewMode) return 'pointer-events-none';
  return props.component.locked ? 'pointer-events-auto cursor-default' : 'pointer-events-auto cursor-move';
});

const borderState = computed(() => {
  const { type, style, customProps, width, height, name } = props.component;
  const color = style.stroke || style.textColor || customProps?.color || '#00f2ff';
  const subColor = style.secondaryColor || customProps?.subColor || withAlpha(color, 0.3);
  const bgColor = style.fill || customProps?.bgColor || 'transparent';
  const title = style.textColor ? (customProps?.title || name) : (customProps?.title || null);
  const borderStyle = customProps?.borderStyle || type;

  return {
    type,
    borderStyle,
    color,
    subColor,
    bgColor,
    title,
    width,
    height
  };
});
</script>

<template>
  <div 
    class="w-full h-full relative select-none pointer-events-none overflow-visible"
    :class="{ '[&_*]:!pointer-events-none': previewMode }"
    :style="{ backgroundColor: borderState.bgColor !== 'transparent' ? borderState.bgColor : undefined }"
  >
    <!-- Universal Perimeter Hit Strips: Only clicking/dragging near the 4 outer border lines selects/moves the border; interior stays click-through -->
    <div class="absolute -top-[8px] left-0 right-0 h-[16px] z-10" :class="hitStripClass" />
    <div class="absolute -bottom-[8px] left-0 right-0 h-[16px] z-10" :class="hitStripClass" />
    <div class="absolute top-0 -left-[8px] bottom-0 w-[16px] z-10" :class="hitStripClass" />
    <div class="absolute top-0 -right-[8px] bottom-0 w-[16px] z-10" :class="hitStripClass" />

    <!-- 0. STYLE: Minimalist Transparent Frame (极简透明边框 - 无任何文字特效，完全透明，精密直角卡角) -->
    <div 
      v-if="borderState.borderStyle === 'deco-border-minimal' || borderState.borderStyle === 'deco-border-clean'"
      class="w-full h-full relative pointer-events-none"
    >
      <svg class="w-full h-full absolute inset-0 pointer-events-none overflow-visible" xmlns="http://www.w3.org/2000/svg">
        <!-- Invisible wider hit corridor for outer boundary line -->
        <rect 
          x="1" 
          y="1" 
          :width="Math.max(2, borderState.width - 2)" 
          :height="Math.max(2, borderState.height - 2)" 
          fill="none" 
          stroke="transparent" 
          stroke-width="12"
          class="pointer-events-auto cursor-move"
        />
        <!-- Crisp outer boundary line -->
        <rect 
          x="1" 
          y="1" 
          :width="Math.max(2, borderState.width - 2)" 
          :height="Math.max(2, borderState.height - 2)" 
          fill="none" 
          :stroke="borderState.color" 
          :stroke-width="props.component.style.strokeWidth || 1.5" 
          :stroke-opacity="props.component.style.strokeOpacity ?? 0.8"
        />
        <!-- 4 Precision Minimal Corner Brackets (16px length, sharp 2.5px width) -->
        <path 
          :d="`M 1 16 L 1 1 L 16 1 M ${borderState.width - 16} 1 L ${borderState.width - 1} 1 L ${borderState.width - 1} 16 M ${borderState.width - 1} ${borderState.height - 16} L ${borderState.width - 1} ${borderState.height - 1} L ${borderState.width - 16} ${borderState.height - 1} M 16 ${borderState.height - 1} L 1 ${borderState.height - 1} L 1 ${borderState.height - 16}`" 
          fill="none" 
          :stroke="borderState.color" 
          stroke-width="2.5"
          class="pointer-events-auto cursor-move"
        />
      </svg>
    </div>

    <!-- 1. STYLE: Neon Cyber Corner (霓虹发光四角标科技框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-neon'"
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded border relative pointer-events-none transition-colors"
        :style="{
          borderColor: withAlpha(borderState.color, 0.55),
          boxShadow: `0 0 14px ${withAlpha(borderState.color, 0.28)}, inset 0 0 12px ${withAlpha(borderState.color, 0.12)}`
        }"
      >
        <!-- 4 High-tech Corner brackets (fixed pixel size, never stretches or distorts) -->
        <div class="absolute -top-[1px] -left-[1px] w-6 h-6 border-t-2 border-l-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
        <div class="absolute -top-[1px] -right-[1px] w-6 h-6 border-t-2 border-r-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
        <div class="absolute -bottom-[1px] -left-[1px] w-6 h-6 border-b-2 border-l-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
        <div class="absolute -bottom-[1px] -right-[1px] w-6 h-6 border-b-2 border-r-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
        
        <!-- Center Accent Bars -->
        <div class="absolute top-0 left-1/2 -translate-x-1/2 w-16 h-[3px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 6px ${borderState.color}` }" />
        <div class="absolute bottom-0 left-1/2 -translate-x-1/2 w-16 h-[3px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 6px ${borderState.color}` }" />

        <!-- Optional Title Header -->
        <div 
          v-if="borderState.title"
          class="flex items-center gap-2 px-3 py-1.5 bg-[#060e1c]/90 border-b text-xs font-mono font-bold tracking-wider pointer-events-auto cursor-move"
          :style="{ borderColor: withAlpha(borderState.color, 0.3), color: borderState.color }"
        >
          <div class="w-1.5 h-3 rounded-[2px]" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 6px ${borderState.color}` }" />
          <span>{{ borderState.title }}</span>
        </div>
      </div>
    </div>

    <!-- 2. STYLE: Tech Chamfer Armor (科技切角装甲框 - 绝对防拉伸像素级切角) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-tech'"
      class="w-full h-full relative pointer-events-none"
    >
      <svg class="w-full h-full absolute inset-0 pointer-events-none overflow-visible">
        <!-- Hit corridor for Chamfer Polygon -->
        <path 
          :d="`M 0 16 L 16 0 L ${Math.max(16, borderState.width - 16)} 0 L ${borderState.width} 16 L ${borderState.width} ${Math.max(16, borderState.height - 16)} L ${Math.max(16, borderState.width - 16)} ${borderState.height} L 16 ${borderState.height} L 0 ${Math.max(16, borderState.height - 16)} Z`" 
          fill="none" 
          stroke="transparent" 
          stroke-width="14" 
          class="pointer-events-auto cursor-move"
        />
        <!-- Main Chamfer Polygon -->
        <path 
          :d="`M 0 16 L 16 0 L ${Math.max(16, borderState.width - 16)} 0 L ${borderState.width} 16 L ${borderState.width} ${Math.max(16, borderState.height - 16)} L ${Math.max(16, borderState.width - 16)} ${borderState.height} L 16 ${borderState.height} L 0 ${Math.max(16, borderState.height - 16)} Z`" 
          fill="none" 
          :stroke="borderState.color" 
          stroke-width="1.5" 
          :style="{ filter: `drop-shadow(0 0 6px ${borderState.color})` }"
        />
        <!-- Inner Accent Lines -->
        <line :x1="Math.min(40, borderState.width * 0.15)" y1="0" :x2="Math.max(borderState.width - 40, borderState.width * 0.85)" y2="0" :stroke="borderState.color" stroke-width="2.5" class="pointer-events-auto cursor-move" />
        <line :x1="Math.min(60, borderState.width * 0.2)" :y1="borderState.height" :x2="Math.max(borderState.width - 60, borderState.width * 0.8)" :y2="borderState.height" :stroke="borderState.color" stroke-width="2" class="pointer-events-auto cursor-move" />
      </svg>
      <div v-if="borderState.title" class="absolute top-2 left-5 text-xs font-mono font-bold pointer-events-auto cursor-move" :style="{ color: borderState.color }">
        {{ borderState.title }}
      </div>
    </div>

    <!-- 3. STYLE: Heavy Mech Plate (重装机甲铆钉框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-mech' || borderState.borderStyle === 'deco-tech-plate'"
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded-md border-2 relative pointer-events-none"
        :style="{ borderColor: withAlpha(borderState.color, 0.6), boxShadow: `0 0 10px ${withAlpha(borderState.color, 0.2)}` }"
      >
        <!-- 4 Rivet Bolts -->
        <div class="absolute top-1.5 left-1.5 w-3 h-3 rounded-full border bg-slate-900 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color, boxShadow: `0 0 4px ${borderState.color}` }" />
        <div class="absolute top-1.5 right-1.5 w-3 h-3 rounded-full border bg-slate-900 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color, boxShadow: `0 0 4px ${borderState.color}` }" />
        <div class="absolute bottom-1.5 left-1.5 w-3 h-3 rounded-full border bg-slate-900 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color, boxShadow: `0 0 4px ${borderState.color}` }" />
        <div class="absolute bottom-1.5 right-1.5 w-3 h-3 rounded-full border bg-slate-900 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color, boxShadow: `0 0 4px ${borderState.color}` }" />

        <!-- Title -->
        <div v-if="borderState.title" class="flex items-center gap-1.5 px-3 py-1 bg-[#060e1c]/90 border-b pointer-events-auto cursor-move" :style="{ borderColor: withAlpha(borderState.color, 0.3) }">
          <div class="w-2 h-2 rotate-45" :style="{ backgroundColor: borderState.color }" />
          <span class="text-xs font-mono font-bold tracking-wider" :style="{ color: borderState.color }">{{ borderState.title }}</span>
        </div>
      </div>
    </div>

    <!-- 4. STYLE: HUD Double Streamer (双线流光HUD框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-hud-double'"
      class="w-full h-full p-1 pointer-events-none"
    >
      <div 
        class="w-full h-full border rounded relative p-1 pointer-events-none"
        :style="{ borderColor: withAlpha(borderState.color, 0.4) }"
      >
        <div 
          class="w-full h-full border rounded relative pointer-events-none"
          :style="{ borderColor: borderState.color, boxShadow: `0 0 8px ${withAlpha(borderState.color, 0.3)}` }"
        >
          <!-- Left & Right Ticks -->
          <div class="absolute left-0 top-1/4 h-6 w-2 -translate-x-[2px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
          <div class="absolute right-0 top-1/4 h-6 w-2 translate-x-[2px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
          <div class="absolute left-0 bottom-1/4 h-6 w-2 -translate-x-[2px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
          <div class="absolute right-0 bottom-1/4 h-6 w-2 translate-x-[2px] pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
        </div>
      </div>
    </div>

    <!-- 5. STYLE: Cyber Corner Cuts (四角发光斜切微框 - 纯绝对定位防形变) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-cyber-corner' || borderState.borderStyle === 'deco-corner-bracket'"
      class="w-full h-full relative pointer-events-none"
    >
      <!-- 4 Corners (always 16px by 16px crisp brackets) -->
      <div class="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
      <div class="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
      <div class="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
      <div class="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 pointer-events-auto cursor-move" :style="{ borderColor: borderState.color }" />
      <!-- Subtle Perimeter Box -->
      <div class="w-full h-full border border-dashed pointer-events-none" :style="{ borderColor: withAlpha(borderState.color, 0.4) }" />
    </div>

    <!-- 6. STYLE: Gradient Pulse (渐变律动科技框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-gradient-pulse'"
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded-lg border-2 relative pointer-events-none"
        :style="{
          borderColor: borderState.color,
          boxShadow: `0 0 16px ${withAlpha(borderState.color, 0.4)}, inset 0 0 14px ${withAlpha(borderState.color, 0.15)}`
        }"
      >
        <!-- Top Glowing Bar -->
        <div 
          class="absolute -top-1.5 left-4 right-4 h-2 rounded-full pointer-events-auto cursor-move"
          :style="{
            background: `linear-gradient(90deg, transparent, ${borderState.color}, transparent)`,
            boxShadow: `0 0 8px ${borderState.color}`
          }"
        />
        <!-- Bottom Glowing Bar -->
        <div 
          class="absolute -bottom-1.5 left-4 right-4 h-2 rounded-full pointer-events-auto cursor-move"
          :style="{
            background: `linear-gradient(90deg, transparent, ${borderState.color}, transparent)`,
            boxShadow: `0 0 8px ${borderState.color}`
          }"
        />
      </div>
    </div>

    <!-- 7. STYLE: Industrial Hazard Yellow Stripe Border (工业警示斜纹框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-hazard' || borderState.borderStyle === 'deco-hazard-stripe'"
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded border-2 relative pointer-events-none"
        :style="{ borderColor: borderState.color }"
      >
        <!-- Top hazard line -->
        <div 
          class="h-3 w-full border-b pointer-events-auto cursor-move"
          :style="{
            borderColor: withAlpha(borderState.color, 0.5),
            backgroundImage: `repeating-linear-gradient(45deg, ${borderState.color}, ${borderState.color} 8px, #0b0f19 8px, #0b0f19 16px)`
          }"
        />
        <!-- Bottom hazard line -->
        <div 
          class="absolute bottom-0 left-0 right-0 h-3 border-t pointer-events-auto cursor-move"
          :style="{
            borderColor: withAlpha(borderState.color, 0.5),
            backgroundImage: `repeating-linear-gradient(45deg, ${borderState.color}, ${borderState.color} 8px, #0b0f19 8px, #0b0f19 16px)`
          }"
        />
      </div>
    </div>

    <!-- 8. STYLE: Minimal Bracket Caliper (极简对角卡尺定位框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-bracket'"
      class="w-full h-full relative pointer-events-none"
    >
      <div class="absolute top-0 left-0 w-6 h-2 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute top-0 left-0 w-2 h-6 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute top-0 right-0 w-6 h-2 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute top-0 right-0 w-2 h-6 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute bottom-0 left-0 w-6 h-2 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute bottom-0 left-0 w-2 h-6 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute bottom-0 right-0 w-6 h-2 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <div class="absolute bottom-0 right-0 w-2 h-6 pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color }" />
      <!-- Faint perimeter -->
      <div class="w-full h-full border pointer-events-none" :style="{ borderColor: withAlpha(borderState.color, 0.2) }" />
    </div>

    <!-- 9. STYLE: Dot Matrix Mesh (点阵发光机箱面板) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-matrix-panel'"
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded border-2 relative pointer-events-none"
        :style="{
          borderColor: borderState.color
        }"
      >
        <div class="absolute top-0 left-2 px-2 py-0.5 text-[9px] font-mono font-bold bg-[#030712] rounded-b border-b border-x pointer-events-auto cursor-move" :style="{ borderColor: borderState.color, color: borderState.color }">
          SYS_PANEL
        </div>
      </div>
    </div>

    <!-- 10. STYLE: Quantum Levitation Box (量子悬浮边框) -->
    <div 
      v-else-if="borderState.borderStyle === 'deco-border-quantum-box'"
      class="w-full h-full relative flex items-center justify-center p-1 pointer-events-none"
    >
      <div 
        class="w-full h-full border border-dashed rounded relative pointer-events-none"
        :style="{ borderColor: withAlpha(borderState.color, 0.6) }"
      >
        <div class="absolute -top-[4px] left-1/4 w-1/2 h-[5px] rounded-full pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 8px ${borderState.color}` }" />
        <div class="absolute -bottom-[4px] left-1/4 w-1/2 h-[5px] rounded-full pointer-events-auto cursor-move" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 8px ${borderState.color}` }" />
      </div>
    </div>

    <!-- 11. STYLE: SCADA Standard Card Frame (SCADA标准工控外框 - Default) -->
    <div 
      v-else
      class="w-full h-full relative pointer-events-none"
    >
      <div 
        class="w-full h-full rounded border relative pointer-events-none"
        :style="{
          borderColor: withAlpha(borderState.color, 0.5),
          boxShadow: `0 0 8px ${withAlpha(borderState.color, 0.15)}`
        }"
      >
        <!-- Header (Only if title is configured) -->
        <div 
          v-if="borderState.title"
          class="flex items-center justify-between px-2.5 py-1.5 bg-[#040816]/90 border-b text-xs font-mono font-bold pointer-events-auto cursor-move"
          :style="{ borderColor: withAlpha(borderState.color, 0.3), color: borderState.color }"
        >
          <div class="flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 rounded-full" :style="{ backgroundColor: borderState.color, boxShadow: `0 0 4px ${borderState.color}` }"></span>
            <span>{{ borderState.title }}</span>
          </div>
          <span class="text-[10px] opacity-70">ONLINE</span>
        </div>
      </div>
    </div>
  </div>
</template>
