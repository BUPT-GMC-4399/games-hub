<template>
  <a href="/" target="_self" class="gh-back-hub" title="返回 BUPT GAMES HUB 游戏广场">
    <span>游戏广场</span>
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
      <path
        d="M5 11L11 5M11 5H6.5M11 5V9.5"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </a>
</template>

<style scoped>
.gh-back-hub {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 14px;
  padding: 5px 12px;
  border-radius: 10px;
  border: 1px solid rgba(167, 139, 250, 0.28);
  background: linear-gradient(135deg, rgba(124, 58, 237, 0.2), rgba(244, 63, 94, 0.14));
  color: var(--vp-c-text-1);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  text-decoration: none;
  transition: border-color 0.2s ease, background 0.2s ease, transform 0.15s ease;
}

.gh-back-hub:hover {
  border-color: rgba(167, 139, 250, 0.65);
  background: linear-gradient(135deg, rgba(124, 58, 237, 0.34), rgba(244, 63, 94, 0.24));
  color: var(--vp-c-text-1);
}

@media (max-width: 767px) {
  .gh-back-hub {
    margin-left: 0;
    margin-top: 12px;
    width: 100%;
    justify-content: center;
    padding: 8px 14px;
  }
}
</style>
