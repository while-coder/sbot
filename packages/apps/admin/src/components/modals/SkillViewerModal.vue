<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { SModal, SButton, toast } from '@qingfeng346/ui-kit'
import { FileExplorer, WebSocketTransport } from '@sbot/chat-ui'
import { sourceBadgeStyle } from '@/utils/badges'

const { t } = useI18n()

const visible = ref(false)
const skillName = ref('')
const skillBadge = ref('')
const skillPath = ref('')
const viewerKey = ref(0)
const transport = new WebSocketTransport()
const initialViewState = computed(() => ({
  expandedPaths: [],
  selectedPath: skillPath.value ? `${skillPath.value.replace(/[\\/]+$/, '')}${skillPath.value.includes('\\') ? '\\' : '/'}SKILL.md` : '',
}))

function open(name: string, badge: string, path: string) {
  if (!path) {
    toast.show('error', 'Missing skill path')
    return
  }
  skillName.value = name
  skillBadge.value = badge
  skillPath.value = path
  viewerKey.value += 1
  visible.value = true
}

function close() {
  visible.value = false
}

defineExpose({ open })
</script>

<template>
  <SModal v-model:show="visible" :title="skillName" width="xl" class="skill-viewer-modal" fill-height :body-scrollable="false">
    <div v-if="skillBadge" style="margin-bottom:8px">
      <span :style="`font-size:10px;padding:1px 6px;border-radius:8px;font-weight:600;${sourceBadgeStyle(skillBadge)}`">{{ skillBadge }}</span>
    </div>

    <div class="skill-viewer-body">
      <FileExplorer
        :key="viewerKey"
        :transport="transport"
        :root="skillPath"
        :view-state="initialViewState"
        editable
      />
    </div>

    <template #footer>
      <SButton type="outline" @click="close">{{ t('common.close') }}</SButton>
    </template>
  </SModal>
</template>

<style scoped>
:global(.skill-viewer-modal > .s-modal-box > .s-modal-body) {
  flex: 1;
}
.skill-viewer-body {
  flex: 1;
  display: flex;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
</style>
