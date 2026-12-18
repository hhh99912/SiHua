<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { 
  X, 
  User, 
  Lock,
  Eye,
  EyeOff,
  ShieldCheck, 
  ShieldAlert, 
  ChevronDown,
  LogIn
} from 'lucide-vue-next';
import {
  currentUser,
  isLoggedIn,
  loginUser,
  logoutUser,
  scadaUserList,
  isUsersLoading,
  isUsingFallbackUsers,
  usersLoadError,
  initScadaUsers,
  ensureScadaUsersLoaded
} from '../utils/auth';

interface Props {
  notice?: string;
  standalone?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  notice: '',
  standalone: false
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'success'): void;
  (e: 'logout'): void;
}>();

const userList = computed(() => scadaUserList.value);
const selectedUsername = ref(
  isLoggedIn.value && currentUser.value.username
    ? currentUser.value.username
    : (scadaUserList.value[0]?.username || '')
);

watch(
  userList,
  (list) => {
    if (!list.length) return;
    if (isLoggedIn.value && currentUser.value.username) {
      const cur = list.find((u) => u.username === currentUser.value.username);
      if (cur && !selectedUsername.value) {
        selectedUsername.value = cur.username;
        return;
      }
    }
    if (!selectedUsername.value || !list.some((u) => u.username === selectedUsername.value)) {
      selectedUsername.value = list[0].username;
    }
  },
  { immediate: true }
);

onMounted(() => {
  ensureScadaUsersLoaded();
});

const password = ref('');
const showPassword = ref(false);
const errorMessage = ref('');
const isSubmitting = ref(false);

const handleLogin = () => {
  errorMessage.value = '';
  if (!selectedUsername.value) {
    errorMessage.value = '请选择用户';
    return;
  }

  isSubmitting.value = true;
  setTimeout(async () => {
    const res = loginUser(selectedUsername.value, password.value);
    if (res.success) {
      if (typeof window !== 'undefined' && (window as any).electronAPI?.userLoggedIn) {
        try {
          const plainUser = JSON.parse(JSON.stringify(currentUser.value));
          await (window as any).electronAPI.userLoggedIn(plainUser);
        } catch {}
      }
      isSubmitting.value = false;
      emit('success');
      emit('close');
    } else {
      isSubmitting.value = false;
      errorMessage.value = res.message;
    }
  }, 150);
};

const handleLogoutToGuest = async () => {
  logoutUser();
  if (typeof window !== 'undefined' && (window as any).electronAPI?.userLoggedIn) {
    try {
      const plainUser = JSON.parse(JSON.stringify(currentUser.value));
      await (window as any).electronAPI.userLoggedIn(plainUser);
    } catch {}
  }
  if (typeof window !== 'undefined' && (window as any).electronAPI?.sendUserAction) {
    try {
      await (window as any).electronAPI.sendUserAction('logout');
    } catch {}
  }
  emit('logout');
  emit('close');
};

const handleCloseModal = () => {
  if (props.standalone && typeof window !== 'undefined' && (window as any).electronAPI?.closeLogin) {
    try {
      (window as any).electronAPI.closeLogin();
    } catch {}
  }
  emit('close');
};
</script>

<template>
  <div
    :class="standalone
      ? 'w-full h-full bg-[#f2eee3] flex flex-col justify-center overflow-y-auto font-sans p-2 select-none text-black'
      : 'fixed inset-0 z-[999999] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-6 animate-in fade-in duration-150 text-black'"
  >
    <!-- 对标凝思米白色工业质感弹框 -->
    <div
      class="bg-[#ebe4d4] border-2 border-[#8c826d] flex flex-col overflow-hidden font-sans shadow-2xl"
      :class="standalone ? 'w-full shadow-none my-auto' : 'w-full max-w-lg'"
    >
      <!-- Header -->
      <div class="px-5 py-3.5 border-b border-[#cfc5b0] flex items-center justify-between bg-[#e5decb]">
        <div class="flex items-center gap-3">
          <div class="p-2 bg-[#d4caaf] border border-[#b8ad96] text-sky-800">
            <ShieldCheck class="w-5 h-5 stroke-[2.2]" />
          </div>
          <div>
            <h2 class="text-base font-bold text-black tracking-wide">SCADA 用户身份认证</h2>
          </div>
        </div>

        <button
          @click="handleCloseModal"
          class="p-1.5 hover:bg-[#ded5bf] border border-[#cfc5b0] text-slate-700 hover:text-black transition-colors cursor-pointer"
        >
          <X class="w-5 h-5" />
        </button>
      </div>

      <!-- Notice Alert if triggered by permission failure -->
      <div v-if="notice" class="mx-5 mt-4 p-3 bg-[#fff8e6] border border-[#e6a23c] flex items-start gap-2 text-xs font-bold text-[#b87a14]">
        <ShieldAlert class="w-4 h-4 text-[#e6a23c] shrink-0 mt-0.5" />
        <div class="leading-relaxed">{{ notice }}</div>
      </div>

      <!-- Form Inputs -->
      <form @submit.prevent="handleLogin" class="p-6 space-y-4">
        <div>
          <div class="flex items-center justify-between mb-1.5">
            <label class="block text-sm font-bold text-black">
              选择用户
            </label>
            <button
              v-if="(userList.length === 0 || isUsingFallbackUsers) && !isUsersLoading"
              type="button"
              @click="initScadaUsers(true)"
              class="text-xs font-medium text-sky-700 hover:text-sky-900 underline cursor-pointer"
            >
              重新获取用户
            </button>
          </div>
          <div class="relative">
            <User class="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              v-model="selectedUsername"
              :disabled="userList.length === 0"
              class="w-full appearance-none bg-white border border-[#b8ad96] hover:border-sky-600 pl-9 pr-9 py-2.5 text-sm font-medium text-black focus:border-sky-700 focus:outline-hidden transition-colors cursor-pointer disabled:bg-slate-100 disabled:cursor-not-allowed"
            >
              <option v-if="userList.length === 0" value="" disabled>
                {{ isUsersLoading ? '正在加载用户列表...' : (usersLoadError || '暂无可用用户') }}
              </option>
              <option
                v-for="u in userList"
                :key="u.id"
                :value="u.username"
                class="bg-white text-black py-1.5 font-medium"
              >
                {{ u.userAlias || u.userName || u.name }}
              </option>
            </select>
            <ChevronDown class="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        </div>

        <div>
          <label class="block text-sm font-bold text-black mb-1.5">
            登录密码
          </label>
          <div class="relative">
            <Lock class="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              placeholder="请输入密码"
              autocomplete="off"
              class="w-full bg-white border border-[#b8ad96] hover:border-sky-600 pl-9 pr-10 py-2.5 text-sm font-medium text-black focus:border-sky-700 focus:outline-hidden transition-colors"
            />
            <button
              type="button"
              @click="showPassword = !showPassword"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-black p-1 cursor-pointer"
              tabindex="-1"
            >
              <EyeOff v-if="showPassword" class="w-4 h-4" />
              <Eye v-else class="w-4 h-4" />
            </button>
          </div>
        </div>

        <div v-if="errorMessage" class="text-xs font-bold text-[#cc0000] bg-[#ffe5e5] border border-[#ff0000] p-2.5">
          {{ errorMessage }}
        </div>

        <button
          type="submit"
          :disabled="isSubmitting"
          class="w-full py-2.5 bg-sky-700 hover:bg-sky-800 border border-sky-950 text-white font-bold text-sm transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 tracking-wide"
        >
          <LogIn class="w-4 h-4" />
          <span>{{ isSubmitting ? '正在登录...' : (isLoggedIn ? '确认切换用户' : '登 录') }}</span>
        </button>

        <button
          v-if="isLoggedIn"
          type="button"
          @click="handleLogoutToGuest"
          class="w-full py-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black text-xs font-medium transition-all cursor-pointer tracking-wide"
        >
          注销登录
        </button>
      </form>
    </div>
  </div>
</template>
