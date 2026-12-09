<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * قرار الاعتماد من قائمة سجل المخاطر دون فتح صفحة الخطر: تعرض بيانات الخطر كاملة (التقييم والأسباب والمعالجة
 * والإجراءات والمؤشرات) قبل القرار، ثم شريط الاعتماد الموحد نفسه بأزراره وملاحظته وسجل قراراته.
 */
import { ACTION_STATUS, fmtDate, SOURCES, TREATMENTS } from '../lib';
import WorkflowBar from './WorkflowBar.vue';

defineProps<{ risk: any; categoryName: string }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'decided'): void }>();
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="card modal modal-wide" style="max-height: 92vh; overflow: auto">
      <h2 style="display: flex; justify-content: space-between; gap: 8px; align-items: start">
        <span><span class="rk-code">{{ risk.code }}</span> · {{ risk.title }}</span>
        <button type="button" class="btn btn-sm" @click="emit('close')">✕</button>
      </h2>
      <p class="pm-muted">
        {{ categoryName }} · {{ SOURCES[risk.source]?.label }}{{ risk.productName ? ` · ${risk.productName}` : '' }}
        · المالك: {{ risk.ownerName ?? '—' }}{{ risk.unitName ? ` (${risk.unitName})` : '' }} · تاريخ التحديد: {{ fmtDate(risk.identifiedDate) }}
      </p>
      <div class="pm-grid2" style="margin: 10px 0">
        <div><span class="pm-muted">الخطر الكامن</span><br><span class="rk-score" :style="{ '--c': risk.inherentLevel.color }">{{ risk.inherentScore }}</span>
          {{ risk.inherentLevel.name }} (احتمالية {{ risk.inherentLikelihood }} × أثر {{ risk.inherentImpact }})</div>
        <div><span class="pm-muted">الخطر المتبقي</span><br><span class="rk-score" :style="{ '--c': risk.residualLevel.color }">{{ risk.residualScore }}</span>
          {{ risk.residualLevel.name }} (احتمالية {{ risk.residualLikelihood }} × أثر {{ risk.residualImpact }})
          <b v-if="risk.aboveAppetite" style="color: var(--danger)"> · فوق حد الرغبة</b></div>
      </div>
      <p v-if="risk.description" style="white-space: pre-line">{{ risk.description }}</p>
      <div class="pm-grid2">
        <div v-if="risk.causes"><b>الأسباب</b><p style="white-space: pre-line">{{ risk.causes }}</p></div>
        <div v-if="risk.consequences"><b>النتائج المحتملة</b><p style="white-space: pre-line">{{ risk.consequences }}</p></div>
      </div>
      <p><b>المعالجة:</b> {{ TREATMENTS[risk.treatment]?.label }}<span v-if="risk.treatmentNote"> — {{ risk.treatmentNote }}</span>
        <span v-if="risk.nextReviewDate" class="pm-muted"> · المراجعة القادمة {{ fmtDate(risk.nextReviewDate) }}</span></p>
      <div v-if="risk.actions?.length" class="table-wrap"><table class="table">
        <thead><tr><th>إجراء المعالجة</th><th>المسؤول</th><th>الموعد</th><th>الحالة</th></tr></thead>
        <tbody><tr v-for="(a, i) in risk.actions" :key="i"><td style="white-space: normal">{{ a.title }}</td><td>{{ a.ownerName ?? '—' }}</td><td>{{ fmtDate(a.dueDate) }}</td><td>{{ ACTION_STATUS[a.status] ?? a.status }}</td></tr></tbody>
      </table></div>
      <div v-if="risk.kris?.length" class="table-wrap" style="margin-top: 8px"><table class="table">
        <thead><tr><th>مؤشر الإنذار المبكر</th><th>الحد</th><th>القيمة الحالية</th></tr></thead>
        <tbody><tr v-for="(k, i) in risk.kris" :key="i" :style="{ color: k.breached ? 'var(--danger)' : '' }"><td>{{ k.name }}</td><td>{{ k.threshold }}</td><td>{{ k.current ?? '—' }}</td></tr></tbody>
      </table></div>
      <p style="margin-top: 8px"><RouterLink :to="`/risk/register/${risk.id}`" class="pm-link">فتح صفحة الخطر كاملة (المراجعات والضوابط والالتزامات)</RouterLink></p>
      <div style="margin-top: 12px">
        <WorkflowBar :item="risk" :base="`/risk/risks/${risk.id}`" :can-submit="false" @changed="emit('decided')" />
      </div>
    </div>
  </div>
</template>
