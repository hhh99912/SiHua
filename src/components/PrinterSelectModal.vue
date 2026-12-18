<script setup lang="ts">
import { computed, watch, ref, onMounted, onBeforeUnmount } from 'vue';
import {
  Printer,
  RefreshCw,
  X,
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  FileText
} from 'lucide-vue-next';
import {
  printerModalState,
  refreshPrinterList,
  confirmScadaPrint,
  openSystemPrintDialog,
  closePrinterModal,
  paginateScadaPrintDocument,
  parsePageRangeInput,
  getPreviewCssForScale
} from '../utils/printerService';

const previewStageRef = ref<HTMLElement | null>(null);
const viewAllScrollMode = ref<boolean>(true);

const isElectronEnv = computed(() => {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).electronAPI?.printer || (window as any).electron?.printer);
});

const paginationResult = computed(() => {
  if (!printerModalState.visible) {
    return {
      geometry: {
        paperWidthMm: 297,
        paperHeightMm: 210,
        marginMm: 7,
        paperWidthPx: 1123,
        paperHeightPx: 794,
        contentWidthPx: 1070,
        contentHeightPx: 730
      },
      pages: []
    };
  }
  return paginateScadaPrintDocument(printerModalState.document, {
    paperSize: printerModalState.paperSize,
    landscape: printerModalState.landscape,
    marginPreset: printerModalState.marginPreset,
    scalePercent: printerModalState.scalePercent,
    fontSizePx: printerModalState.fontSizePx,
    showHeaderFooter: printerModalState.showHeaderFooter,
    repeatTableHeader: printerModalState.repeatTableHeader
  });
});

const totalPages = computed(() => Math.max(1, paginationResult.value.pages.length));

const pageSelectionResult = computed(() =>
  parsePageRangeInput(
    printerModalState.pageMode,
    printerModalState.maxPageCount,
    printerModalState.pageRangeText,
    totalPages.value
  )
);

const selectedPageSet = computed(() => new Set(pageSelectionResult.value.pages));

const displayedPages = computed(() => {
  const all = paginationResult.value.pages;
  if (viewAllScrollMode.value) return all;
  const idx = Math.min(Math.max(1, printerModalState.currentPreviewPage), all.length) - 1;
  return all[idx] ? [all[idx]] : [];
});

const previewCss = computed(() =>
  getPreviewCssForScale(printerModalState.fontSizePx, printerModalState.scalePercent)
);

watch(totalPages, (n) => {
  if (printerModalState.currentPreviewPage > n) {
    printerModalState.currentPreviewPage = n;
  }
  if (printerModalState.maxPageCount > n) {
    printerModalState.maxPageCount = n;
  }
  if (printerModalState.pageMode === 'all') {
    printerModalState.maxPageCount = n;
  }
});

watch(
  () => printerModalState.visible,
  (vis) => {
    if (vis) {
      printerModalState.maxPageCount = totalPages.value;
      if (totalPages.value > 1) {
        printerModalState.pageRangeText = `1-${Math.min(2, totalPages.value)}`;
      } else {
        printerModalState.pageRangeText = '1';
      }
      fitPreviewToStage();
    }
  }
);

watch(
  () => [printerModalState.paperSize, printerModalState.landscape],
  () => {
    fitPreviewToStage();
  }
);

const fitPreviewToStage = () => {
  requestAnimationFrame(() => {
    const stage = previewStageRef.value;
    if (!stage) return;
    const availW = Math.max(360, stage.clientWidth - 48);
    const paperW = paginationResult.value.geometry.paperWidthPx || 1123;
    const fitZoom = Number(Math.max(0.35, Math.min(1.05, availW / paperW)).toFixed(2));
    printerModalState.previewZoom = fitZoom;
  });
};

const goToPage = (pageNum: number) => {
  const clamped = Math.min(Math.max(1, pageNum), totalPages.value);
  printerModalState.currentPreviewPage = clamped;
  if (viewAllScrollMode.value && previewStageRef.value) {
    const el = previewStageRef.value.querySelector(`[data-preview-page="${clamped}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
};

const handleConfirmPrint = () => {
  if (pageSelectionResult.value.error) {
    printerModalState.error = pageSelectionResult.value.error;
    return;
  }
  confirmScadaPrint(paginationResult.value.pages, pageSelectionResult.value.pages);
};

const handleSystemDialogPrint = () => {
  if (pageSelectionResult.value.error) {
    printerModalState.error = pageSelectionResult.value.error;
    return;
  }
  openSystemPrintDialog(paginationResult.value.pages, pageSelectionResult.value.pages);
};

const canConfirmPrint = computed(() => {
  if (printerModalState.printing || printerModalState.loading) return false;
  if (pageSelectionResult.value.pages.length === 0 || Boolean(pageSelectionResult.value.error)) return false;
  if (isElectronEnv.value && !printerModalState.selectedDeviceName) return false;
  return true;
});

const onKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && printerModalState.visible && !printerModalState.printing) {
    closePrinterModal();
  }
};

onMounted(() => {
  window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown);
});
</script>

<template>
  <div
    v-if="printerModalState.visible"
    class="fixed inset-0 z-[99999] bg-slate-950/60 flex items-center justify-center p-3 print:hidden select-none font-sans"
    @click.self="closePrinterModal"
  >
    <div class="w-[96vw] max-w-[1180px] h-[90vh] max-h-[840px] bg-[#f7f4eb] border-2 border-[#7b705b] shadow-2xl flex flex-col overflow-hidden text-slate-900">
      <!-- 1. 顶栏 -->
      <div class="h-10 px-3.5 bg-[#ebe4d4] border-b border-[#b8ad96] flex items-center justify-between shrink-0">
        <div class="flex items-center gap-2 text-[13.5px] font-semibold text-slate-900">
          <Printer class="w-4 h-4 text-sky-700" />
          <span>{{ printerModalState.title }}</span>
          <span class="px-1.5 py-0.5 text-[11px] bg-white border border-[#b8ad96] text-slate-700 font-mono font-normal">
            {{ printerModalState.paperSize }} · {{ printerModalState.landscape ? '横向' : '纵向' }} · 共 {{ totalPages }} 页
          </span>
        </div>
        <button
          @click="closePrinterModal"
          :disabled="printerModalState.printing"
          class="p-1 text-slate-700 hover:text-slate-950 hover:bg-[#ddd4c0] cursor-pointer disabled:opacity-40"
          title="关闭预览"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- 2. 主体双栏：左侧排版与打印机设置 + 右侧所见即所得多页预览 -->
      <div class="flex-1 flex min-h-0 overflow-hidden">
        <!-- 左侧控制栏 -->
        <div class="w-[330px] shrink-0 bg-[#f4efe4] border-r border-[#b8ad96] flex flex-col min-h-0">
          <div class="flex-1 overflow-y-auto p-3 space-y-3 text-[12px]">
            <!-- 2.1 打印机选择 (Electron 显示设备列表，浏览器显示系统打印提示) -->
            <div class="bg-white border border-[#c8bfaa] p-2.5 space-y-2">
              <div class="flex items-center justify-between border-b border-slate-200 pb-1.5">
                <span class="font-semibold text-slate-900">目标打印机</span>
                <button
                  v-if="isElectronEnv"
                  @click="refreshPrinterList(true)"
                  :disabled="printerModalState.loading"
                  class="px-2 py-0.5 bg-[#f4efe4] hover:bg-[#ebe4d4] border border-[#b8ad96] text-slate-800 text-[11.5px] flex items-center gap-1 cursor-pointer"
                  title="刷新系统打印机列表"
                >
                  <RefreshCw class="w-3 h-3" :class="{ 'animate-spin': printerModalState.loading }" />
                  <span>刷新</span>
                </button>
              </div>

              <template v-if="isElectronEnv">
                <div
                  v-if="printerModalState.loading && printerModalState.printers.length === 0"
                  class="py-3 text-center text-slate-500 flex items-center justify-center gap-1.5"
                >
                  <RefreshCw class="w-3.5 h-3.5 animate-spin text-sky-600" />
                  <span>正在检索打印机...</span>
                </div>
                <div
                  v-else-if="printerModalState.printers.length === 0"
                  class="py-2.5 px-2 bg-amber-50 border border-amber-300 text-amber-900 text-[11.5px]"
                >
                  未检测到默认打印机，可点击左下角“系统打印弹窗”选择设备或导出 PDF。
                </div>
                <div v-else class="max-h-[138px] overflow-y-auto space-y-1.5 pr-0.5">
                  <label
                    v-for="printer in printerModalState.printers"
                    :key="printer.name"
                    class="flex items-start gap-2 p-2 border cursor-pointer transition-colors"
                    :class="
                      printerModalState.selectedDeviceName === printer.name
                        ? 'bg-sky-50 border-sky-600'
                        : 'bg-[#faf8f3] border-[#d5ccb8] hover:bg-[#f2eee3]'
                    "
                  >
                    <input
                      type="radio"
                      name="scada-printer-select"
                      :value="printer.name"
                      v-model="printerModalState.selectedDeviceName"
                      class="mt-0.5 accent-sky-700 cursor-pointer"
                    />
                    <div class="flex-1 min-w-0">
                      <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="font-medium text-slate-900 truncate">{{ printer.displayName || printer.name }}</span>
                        <span v-if="printer.isDefault" class="px-1 text-[10.5px] bg-sky-100 text-sky-800 border border-sky-300">默认</span>
                        <span
                          v-if="printer.online !== false"
                          class="px-1 text-[10.5px] bg-emerald-50 text-emerald-700 border border-emerald-300 flex items-center gap-0.5"
                        >
                          <CheckCircle2 class="w-2.5 h-2.5" />就绪
                        </span>
                        <span v-else class="px-1 text-[10.5px] bg-amber-50 text-amber-700 border border-amber-300">脱机</span>
                      </div>
                    </div>
                  </label>
                </div>
              </template>
              <div v-else class="text-[11.5px] text-slate-600">
                当前处于浏览器调试模式，点击“确认打印”后将通过系统打印框输出当前调整好的多页文档。
              </div>
            </div>

            <!-- 2.2 版面格式调整 -->
            <div class="bg-white border border-[#c8bfaa] p-2.5 space-y-2.5">
              <div class="font-semibold text-slate-900 border-b border-slate-200 pb-1.5">版面格式调整</div>

              <!-- 纸张 + 方向 -->
              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="text-[11.5px] text-slate-700 font-medium">纸张大小</label>
                  <select
                    v-model="printerModalState.paperSize"
                    class="w-full h-7 px-2 bg-white border border-[#b8ad96] text-[12px] text-slate-900 cursor-pointer"
                  >
                    <option value="A4">A4 (标准)</option>
                    <option value="A3">A3 (宽幅)</option>
                    <option value="Letter">Letter</option>
                  </select>
                </div>

                <div class="space-y-1">
                  <label class="text-[11.5px] text-slate-700 font-medium">打印方向</label>
                  <div class="grid grid-cols-2 h-7 border border-[#b8ad96]">
                    <button
                      type="button"
                      @click="printerModalState.landscape = false"
                      class="text-[12px] cursor-pointer"
                      :class="!printerModalState.landscape ? 'bg-sky-700 text-white font-semibold' : 'bg-[#faf8f3] text-slate-800 hover:bg-[#ebe4d4]'"
                    >
                      纵向
                    </button>
                    <button
                      type="button"
                      @click="printerModalState.landscape = true"
                      class="text-[12px] border-l border-[#b8ad96] cursor-pointer"
                      :class="printerModalState.landscape ? 'bg-sky-700 text-white font-semibold' : 'bg-[#faf8f3] text-slate-800 hover:bg-[#ebe4d4]'"
                    >
                      横向
                    </button>
                  </div>
                </div>
              </div>

              <!-- 页边距 + 字号 -->
              <div class="grid grid-cols-2 gap-2">
                <div class="space-y-1">
                  <label class="text-[11.5px] text-slate-700 font-medium">页边距</label>
                  <select
                    v-model="printerModalState.marginPreset"
                    class="w-full h-7 px-2 bg-white border border-[#b8ad96] text-[12px] text-slate-900 cursor-pointer"
                  >
                    <option value="narrow">窄边距 (7mm)</option>
                    <option value="normal">标准边距 (12mm)</option>
                    <option value="minimal">紧凑边距 (4mm)</option>
                  </select>
                </div>

                <div class="space-y-1">
                  <label class="text-[11.5px] text-slate-700 font-medium">正文基准字号</label>
                  <select
                    v-model.number="printerModalState.fontSizePx"
                    class="w-full h-7 px-2 bg-white border border-[#b8ad96] text-[12px] text-slate-900 cursor-pointer"
                  >
                    <option :value="9">超紧凑 (9px)</option>
                    <option :value="10">紧凑 (10px)</option>
                    <option :value="11">标准 (11px)</option>
                    <option :value="12">清晰 (12px)</option>
                    <option :value="14">大号 (14px)</option>
                  </select>
                </div>
              </div>

              <!-- 内容缩放滑块 + 快捷预设 -->
              <div class="space-y-1">
                <div class="flex items-center justify-between">
                  <label class="text-[11.5px] text-slate-700 font-medium">内容缩放比例</label>
                  <span class="font-mono text-[11.5px] text-sky-800 font-semibold">{{ printerModalState.scalePercent }}%</span>
                </div>
                <input
                  type="range"
                  min="60"
                  max="125"
                  step="5"
                  v-model.number="printerModalState.scalePercent"
                  class="w-full accent-sky-700 cursor-pointer"
                />
                <div class="grid grid-cols-4 gap-1">
                  <button
                    v-for="pct in [75, 85, 100, 115]"
                    :key="pct"
                    type="button"
                    @click="printerModalState.scalePercent = pct"
                    class="py-0.5 text-[11px] border font-mono cursor-pointer"
                    :class="printerModalState.scalePercent === pct ? 'bg-sky-700 text-white border-sky-800' : 'bg-[#faf8f3] text-slate-700 border-[#c8bfaa] hover:bg-[#ebe4d4]'"
                  >
                    {{ pct }}%
                  </button>
                </div>
              </div>

              <!-- 选项复选 -->
              <div class="pt-1 border-t border-slate-200 space-y-1.5 text-[11.5px] text-slate-800">
                <label class="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" v-model="printerModalState.showHeaderFooter" class="accent-sky-700 cursor-pointer" />
                  <span>显示标题栏与页脚页码 (第 X / N 页)</span>
                </label>
                <label
                  v-if="printerModalState.document?.kind !== 'report'"
                  class="flex items-center gap-2 cursor-pointer"
                >
                  <input type="checkbox" v-model="printerModalState.repeatTableHeader" class="accent-sky-700 cursor-pointer" />
                  <span>多页表格每页顶部重复表头</span>
                </label>
              </div>
            </div>

            <!-- 2.3 打印页数 / 页码范围与份数 -->
            <div class="bg-white border border-[#c8bfaa] p-2.5 space-y-2">
              <div class="flex items-center justify-between border-b border-slate-200 pb-1.5">
                <span class="font-semibold text-slate-900">打印页数与份数</span>
                <span class="text-[11px] font-mono text-sky-800">
                  共 {{ totalPages }} 页
                </span>
              </div>

              <div class="space-y-1.5 text-[12px]">
                <label class="flex items-center gap-2 cursor-pointer">
                  <input type="radio" value="all" v-model="printerModalState.pageMode" class="accent-sky-700 cursor-pointer" />
                  <span>打印全部页面 (1 ~ {{ totalPages }} 页)</span>
                </label>

                <div class="flex items-center gap-2">
                  <label class="flex items-center gap-2 cursor-pointer shrink-0">
                    <input type="radio" value="count" v-model="printerModalState.pageMode" class="accent-sky-700 cursor-pointer" />
                    <span>指定打印前</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    :max="totalPages"
                    v-model.number="printerModalState.maxPageCount"
                    @focus="printerModalState.pageMode = 'count'"
                    class="w-16 h-6 px-1.5 bg-white border border-[#b8ad96] text-center font-mono text-[12px]"
                  />
                  <span class="text-slate-700">页</span>
                </div>

                <div class="flex items-center gap-2">
                  <label class="flex items-center gap-2 cursor-pointer shrink-0">
                    <input type="radio" value="range" v-model="printerModalState.pageMode" class="accent-sky-700 cursor-pointer" />
                    <span>自定义页码</span>
                  </label>
                  <input
                    type="text"
                    v-model="printerModalState.pageRangeText"
                    @focus="printerModalState.pageMode = 'range'"
                    placeholder="如 1-3 或 1,3"
                    class="flex-1 min-w-0 h-6 px-2 bg-white border border-[#b8ad96] font-mono text-[12px]"
                  />
                </div>
              </div>

              <div
                v-if="pageSelectionResult.error"
                class="px-2 py-1 bg-rose-50 border border-rose-300 text-rose-700 text-[11.5px]"
              >
                {{ pageSelectionResult.error }}
              </div>
              <div v-else class="px-2 py-1 bg-sky-50 border border-sky-200 text-sky-900 text-[11.5px] flex items-center justify-between">
                <span>本次实际打印:</span>
                <strong class="font-mono">{{ pageSelectionResult.pages.length }} 页</strong>
              </div>

              <div class="flex items-center justify-between pt-1 border-t border-slate-200">
                <label class="text-[11.5px] text-slate-700 font-medium">打印份数</label>
                <div class="flex items-center gap-1.5">
                  <input
                    type="number"
                    min="1"
                    max="20"
                    v-model.number="printerModalState.copies"
                    class="w-16 h-6 px-1.5 bg-white border border-[#b8ad96] text-center font-mono text-[12px]"
                  />
                  <span class="text-[11.5px] text-slate-600">份</span>
                </div>
              </div>
            </div>

            <!-- 状态 / 错误提示 -->
            <div
              v-if="printerModalState.error"
              class="p-2 bg-rose-50 border border-rose-300 text-rose-700 text-[11.5px] flex items-start gap-1.5"
            >
              <AlertCircle class="w-4 h-4 shrink-0 mt-0.5" />
              <span>{{ printerModalState.error }}</span>
            </div>
            <div
              v-else-if="printerModalState.statusMsg"
              class="p-2 bg-sky-50 border border-sky-300 text-sky-800 text-[11.5px] flex items-center gap-1.5"
            >
              <FileText class="w-4 h-4 shrink-0" />
              <span>{{ printerModalState.statusMsg }}</span>
            </div>
          </div>

          <!-- 左侧底栏动作按钮 -->
          <div class="p-3 bg-[#ebe4d4] border-t border-[#b8ad96] space-y-2 shrink-0">
            <button
              @click="handleConfirmPrint"
              :disabled="!canConfirmPrint"
              class="w-full py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-45 text-white font-semibold text-[13px] flex items-center justify-center gap-1.5 cursor-pointer border border-sky-900 shadow-xs"
            >
              <Printer class="w-4 h-4" />
              <span>{{ printerModalState.printing ? '发送打印指令中...' : `确认打印 (${pageSelectionResult.pages.length} 页)` }}</span>
            </button>
            <div class="flex items-center justify-between gap-2">
              <button
                @click="handleSystemDialogPrint"
                :disabled="printerModalState.printing || pageSelectionResult.pages.length === 0 || Boolean(pageSelectionResult.error)"
                class="flex-1 py-1 bg-white hover:bg-[#e4dcce] disabled:opacity-45 border border-[#b8ad96] text-slate-800 text-[12px] cursor-pointer"
                title="调用操作系统打印设置弹窗（支持打印为 PDF 等）"
              >
                系统打印弹窗
              </button>
              <button
                @click="closePrinterModal"
                :disabled="printerModalState.printing"
                class="px-4 py-1 bg-white hover:bg-[#e4dcce] disabled:opacity-45 border border-[#b8ad96] text-slate-800 text-[12px] cursor-pointer"
              >
                取消
              </button>
            </div>
          </div>
        </div>

        <!-- 右侧真实分页预览区 -->
        <div class="flex-1 flex flex-col min-w-0 min-h-0 bg-slate-300">
          <!-- 预览顶部导航工具条 -->
          <div class="h-9 px-3 bg-slate-200 border-b border-slate-400 flex items-center justify-between gap-2 text-[12px] text-slate-800 shrink-0">
            <div class="flex items-center gap-1.5">
              <button
                @click="goToPage(printerModalState.currentPreviewPage - 1)"
                :disabled="printerModalState.currentPreviewPage <= 1"
                class="px-1.5 py-0.5 bg-white hover:bg-slate-100 disabled:opacity-40 border border-slate-400 cursor-pointer flex items-center"
                title="上一页"
              >
                <ChevronLeft class="w-3.5 h-3.5" />
              </button>
              <span class="font-mono px-1.5">
                第 <strong>{{ printerModalState.currentPreviewPage }}</strong> / {{ totalPages }} 页
              </span>
              <button
                @click="goToPage(printerModalState.currentPreviewPage + 1)"
                :disabled="printerModalState.currentPreviewPage >= totalPages"
                class="px-1.5 py-0.5 bg-white hover:bg-slate-100 disabled:opacity-40 border border-slate-400 cursor-pointer flex items-center"
                title="下一页"
              >
                <ChevronRight class="w-3.5 h-3.5" />
              </button>

              <button
                @click="viewAllScrollMode = !viewAllScrollMode"
                class="ml-2 px-2 py-0.5 border border-slate-400 cursor-pointer text-[11.5px]"
                :class="viewAllScrollMode ? 'bg-sky-700 text-white border-sky-800' : 'bg-white text-slate-800 hover:bg-slate-100'"
              >
                {{ viewAllScrollMode ? '连页滚动视图' : '单页翻页视图' }}
              </button>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                @click="printerModalState.previewZoom = Number(Math.max(0.35, printerModalState.previewZoom - 0.1).toFixed(2))"
                class="p-1 bg-white hover:bg-slate-100 border border-slate-400 cursor-pointer"
                title="缩小预览"
              >
                <ZoomOut class="w-3.5 h-3.5" />
              </button>
              <span class="font-mono w-12 text-center">{{ Math.round(printerModalState.previewZoom * 100) }}%</span>
              <button
                @click="printerModalState.previewZoom = Number(Math.min(1.3, printerModalState.previewZoom + 0.1).toFixed(2))"
                class="p-1 bg-white hover:bg-slate-100 border border-slate-400 cursor-pointer"
                title="放大预览"
              >
                <ZoomIn class="w-3.5 h-3.5" />
              </button>
              <button
                @click="fitPreviewToStage"
                class="px-2 py-0.5 bg-white hover:bg-slate-100 border border-slate-400 text-[11.5px] cursor-pointer"
              >
                适合窗口
              </button>
            </div>
          </div>

          <!-- 纸张预览滚动画布 -->
          <div ref="previewStageRef" class="flex-1 overflow-auto p-5 space-y-5 flex flex-col items-center">
            <div
              v-for="page in displayedPages"
              :key="page.pageNumber"
              :data-preview-page="page.pageNumber"
              class="flex flex-col items-center shrink-0"
              :style="{
                width: `${Math.round(paginationResult.geometry.paperWidthPx * printerModalState.previewZoom)}px`
              }"
            >
              <!-- 单张物理纸张卡片标签 -->
              <div class="w-full flex items-center justify-between text-[11px] font-mono text-slate-700 mb-1 px-0.5">
                <span>第 {{ page.pageNumber }} 页</span>
                <span
                  v-if="selectedPageSet.has(page.pageNumber)"
                  class="px-1.5 py-0.2 bg-emerald-700 text-white text-[10.5px]"
                >
                  将打印
                </span>
                <span
                  v-else
                  class="px-1.5 py-0.2 bg-slate-500 text-white text-[10.5px]"
                >
                  不在选定范围内（不打印）
                </span>
              </div>

              <!-- 真实缩放后的纸张页面 -->
              <div
                class="bg-white shadow-xl border border-slate-400 relative overflow-hidden transition-opacity"
                :class="selectedPageSet.has(page.pageNumber) ? 'opacity-100' : 'opacity-45 grayscale'"
                :style="{
                  width: `${Math.round(paginationResult.geometry.paperWidthPx * printerModalState.previewZoom)}px`,
                  height: `${Math.round(paginationResult.geometry.paperHeightPx * printerModalState.previewZoom)}px`
                }"
              >
                <div
                  class="bg-white text-slate-900 select-text"
                  :style="{
                    width: `${paginationResult.geometry.paperWidthPx}px`,
                    height: `${paginationResult.geometry.paperHeightPx}px`,
                    padding: `${Math.round(paginationResult.geometry.marginMm * (96 / 25.4))}px`,
                    boxSizing: 'border-box',
                    transform: `scale(${printerModalState.previewZoom})`,
                    transformOrigin: 'top left',
                    overflow: 'hidden'
                  }"
                  v-html="`<style>${previewCss}</style>${page.innerHtml}`"
                ></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
