import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Boxes, Cpu, LoaderCircle, Package, Plug, RefreshCw } from 'lucide-react';
import { getHealth, listPlugins } from './api.js';
import Icon from './Icon.jsx';
import GradientText from './components/reactbits/GradientText.jsx';
import SpotlightCard from './components/reactbits/SpotlightCard.jsx';

const STATUS_META = {
  ACTIVE: { label: '已启用', hint: '可正常参与解析与索引' },
  DISABLED: { label: '已禁用', hint: '命中禁用名单，不参与解析' },
  INCOMPATIBLE: { label: '版本不兼容', hint: 'SPI 版本与宿主不一致' },
  FAILED: { label: '加载失败', hint: '加载期异常，已被隔离' }
};

const STATUS_ORDER = ['ACTIVE', 'DISABLED', 'INCOMPATIBLE', 'FAILED'];

function normalizePlugins(result) {
  if (!Array.isArray(result)) return [];
  return result.map((plugin, index) => ({
    id: String(plugin?.id || plugin?.name || `plugin-${index}`),
    name: plugin?.name || plugin?.id || '未命名插件',
    version: plugin?.version || '—',
    spiApiVersion: plugin?.spiApiVersion || '—',
    description: plugin?.description || '',
    author: plugin?.author || '未知作者',
    builtin: Boolean(plugin?.builtin),
    status: STATUS_META[plugin?.status] ? plugin.status : 'FAILED',
    extensions: Array.isArray(plugin?.extensions) ? plugin.extensions : [],
    source: plugin?.source || '',
    reason: plugin?.reason || ''
  }));
}

function PluginCard({ plugin, index }) {
  const meta = STATUS_META[plugin.status];
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay: Math.min(index * 0.04, 0.2), ease: 'easeOut' }}
    >
      <SpotlightCard className={`plugin-card status-${plugin.status.toLowerCase()}`} spotlightColor="rgba(75, 97, 74, 0.08)">
        <header className="plugin-card-head">
          <div>
            <span className={`plugin-badge ${plugin.status.toLowerCase()}`}><i className="plugin-dot" />{meta.label}</span>
            <h3>{plugin.name}</h3>
          </div>
          <span className={plugin.builtin ? 'plugin-origin builtin' : 'plugin-origin external'}>{plugin.builtin ? '内置' : '外部 JAR'}</span>
        </header>

        <p className="plugin-desc">{plugin.description || '该插件未提供描述信息。'}</p>

        <dl className="plugin-meta">
          <div><dt>版本</dt><dd>{plugin.version}</dd></div>
          <div><dt>SPI</dt><dd>v{plugin.spiApiVersion}</dd></div>
          <div><dt>作者</dt><dd>{plugin.author}</dd></div>
          <div><dt>来源</dt><dd title={plugin.source || '内置模块'}>{plugin.source || '内置模块'}</dd></div>
        </dl>

        <div className="plugin-extensions" aria-label={`${plugin.name} 支持的格式`}>
          {plugin.extensions.length
            ? plugin.extensions.map((ext) => <span key={ext} className="extension-chip">{String(ext).toUpperCase()}</span>)
            : <span className="extension-chip muted">未声明格式</span>}
        </div>

        {plugin.reason && (
          <p className="plugin-reason" role="status">
            <Icon name="alert" size={14} />
            <span><strong>隔离诊断</strong>{plugin.reason}</span>
          </p>
        )}
      </SpotlightCard>
    </motion.div>
  );
}

export default function Plugins({ onOpenLlmSettings }) {
  const [plugins, setPlugins] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  const load = useCallback(async ({ silent = false } = {}) => {
    if (silent) setRefreshing(true); else setLoading(true);
    setError(null);
    const [pluginsResult, healthResult] = await Promise.allSettled([listPlugins(), getHealth()]);
    if (pluginsResult.status === 'fulfilled') setPlugins(normalizePlugins(pluginsResult.value));
    else setError(pluginsResult.reason);
    if (healthResult.status === 'fulfilled') {
      setHealth(healthResult.value && typeof healthResult.value === 'object' ? healthResult.value : null);
      setHealthError('');
    } else {
      setHealthError(healthResult.reason?.message || '健康检查失败');
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const counts = STATUS_ORDER.reduce(
    (acc, status) => ({ ...acc, [status]: plugins.filter((plugin) => plugin.status === status).length }),
    {}
  );
  const externalCount = plugins.filter((plugin) => !plugin.builtin).length;
  const visible = statusFilter === 'ALL' ? plugins : plugins.filter((plugin) => plugin.status === statusFilter);

  const configured = Boolean(health?.llmConfigured);
  const modelLabel = healthError ? '无法获取' : configured ? (health?.llmModel || '未命名模型') : '未配置';

  return (
    <div className="plugins-view">
      <section className="plugins-heading">
        <div>
          <span className="eyebrow">EXTENSIONS · ISOLATED SPI</span>
          <h2><GradientText colors={['#1c1e1a', '#5b6757', '#1c1e1a']}>扩展插件管理</GradientText></h2>
          <p>内置解析器与外部 plugins/ 目录中的独立格式插件一览；插件异常或版本不兼容时自动沙箱隔离并呈现诊断信息。</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => load({ silent: true })} disabled={loading || refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          {refreshing ? '正在刷新…' : '刷新状态'}
        </button>
      </section>

      <section className="runtime-strip" aria-label="运行时状态">
        <article className="runtime-card">
          <Cpu size={17} />
          <div><span>服务状态</span><strong>{healthError ? '不可达' : health?.status || '—'}</strong></div>
        </article>
        <article className="runtime-card">
          <Package size={17} />
          <div><span>插件 SPI 版本</span><strong>{healthError ? '—' : `v${health?.spiApiVersion || '—'}`}</strong></div>
        </article>
        <article className={`runtime-card model ${configured ? 'configured' : 'unconfigured'}`}>
          <Plug size={17} />
          <div>
            <span>伴读模型</span>
            <strong data-testid="model-badge">{modelLabel}</strong>
            {!healthError && !configured && (
              <small>
                未配置 BOOKMIND_LLM_API_KEY，本地检索与阅读不受影响
                {onOpenLlmSettings && (
                  <>
                    {' · '}
                    <button type="button" className="text-button" onClick={onOpenLlmSettings}>立即配置</button>
                  </>
                )}
              </small>
            )}
            {healthError && <small>{healthError}</small>}
          </div>
        </article>
      </section>

      <div className="plugin-toolbar">
        <div className="plugin-filters" role="group" aria-label="按状态筛选插件">
          <button type="button" className={statusFilter === 'ALL' ? 'filter-chip active' : 'filter-chip'} aria-pressed={statusFilter === 'ALL'} onClick={() => setStatusFilter('ALL')}>全部 {plugins.length}</button>
          {STATUS_ORDER.map((status) => (
            <button key={status} type="button" className={statusFilter === status ? 'filter-chip active' : 'filter-chip'} aria-pressed={statusFilter === status} onClick={() => setStatusFilter(status)}>
              {STATUS_META[status].label} {counts[status]}
            </button>
          ))}
        </div>
        <p className="plugin-total"><Boxes size={14} />共 {plugins.length} 个插件 · 内置 {plugins.length - externalCount} · 外部 {externalCount}</p>
      </div>

      {error && (
        <div className="notice error" role="alert">
          <Icon name="alert" />
          <div><strong>{error.code || '插件状态获取失败'}</strong><p>{error.message || '无法连接后端插件服务。'}</p></div>
          <button type="button" className="text-button" onClick={() => load()}>重试</button>
        </div>
      )}

      {loading ? (
        <div className="plugin-grid" aria-label="正在加载插件">
          {[1, 2, 3].map((item) => <div className="plugin-card skeleton" key={item}><div className="skeleton-lines"><span /><span /><span /></div></div>)}
        </div>
      ) : visible.length ? (
        <div className="plugin-grid">{visible.map((plugin, index) => <PluginCard key={plugin.id} plugin={plugin} index={index} />)}</div>
      ) : !error && (
        <div className="empty-state">
          <Plug size={32} />
          <h3>{plugins.length ? '没有该状态的插件' : '还没有发现任何插件'}</h3>
          <p>{plugins.length ? '切换筛选条件查看其它状态的插件。' : '内置 TXT 解析器会随宿主启动注册；外部插件需放入 plugins/ 目录后重启服务。'}</p>
          {plugins.length ? <button className="text-button" type="button" onClick={() => setStatusFilter('ALL')}>查看全部插件</button> : <button className="text-button" type="button" onClick={() => load()}>重新检测</button>}
        </div>
      )}

      {refreshing && <p className="plugin-refreshing" role="status"><LoaderCircle size={13} className="spin" />正在向后端重新读取插件状态…</p>}
    </div>
  );
}
