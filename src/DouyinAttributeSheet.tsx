import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, LoaderCircle, RefreshCw } from 'lucide-react';
import { CategoryField } from './CategoryPicker';
import { platformMeta } from './platforms';
import type { Shop } from './types';

/**
 * 按类目导出属性清单。
 *
 * 为什么需要它：抖店每个叶子类目的属性集合都不一样（轮胎 24 项、手机数据线 19 项、
 * 服饰又是另一套），模板里写死任何一套都只对一个类目有效。这里直接读后台 schema，
 * 把「属性名称 / 后台必填 / 填写说明」按后台原样导出，粘进商品模板的属性区即可。
 */
export function DouyinAttributeSheet() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [shopId, setShopId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categoryPath, setCategoryPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ path: string; count: number; required: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void window.desktop
      .load()
      .then((workspace) => {
        if (!alive) return;
        const douyin = (workspace.shops || []).filter(
          (shop) => shop.platform === 'douyin' && platformMeta(shop.platform).enabled,
        );
        setShops(douyin);
        setShopId((current) => current || douyin[0]?.id || '');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const exportSheet = useCallback(async () => {
    if (!categoryId) {
      setError('先选一个最末一级类目');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await window.desktop.douyinAttributeSheet({
        categoryId,
        categoryPath,
      });
      setSaved(result);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '导出失败，请重试');
    } finally {
      setBusy(false);
    }
  }, [categoryId, categoryPath]);

  return (
    <div className="attribute-sheet">
      <h3>按类目导出属性清单</h3>
      <p className="quiet-note">
        抖店每个类目的属性不一样，模板里的属性区按这份清单填。这里只读取后台字段，不会发布或保存任何商品。
      </p>

      {shops.length > 1 ? (
        <label className="field">
          <span>店铺</span>
          <select value={shopId} onChange={(event) => setShopId(event.target.value)}>
            {shops.map((shop) => (
              <option key={shop.id} value={shop.id}>
                {shop.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="field">
        <span>类目</span>
        <div>
          <p className={categoryPath ? '' : 'quiet-note'}>
            {categoryPath || (shopId ? '还没选类目' : '先在店铺管理里加一个抖店店铺')}
          </p>
          {shopId ? (
            <CategoryField
              value={categoryPath}
              shopId={shopId}
              onChange={(selection) => {
                setCategoryId(String(selection.id));
                setCategoryPath(selection.path);
                setSaved(null);
              }}
            />
          ) : null}
        </div>
      </div>

      <div className="attribute-sheet-actions">
        <button
          className="button"
          type="button"
          onClick={() => void exportSheet()}
          disabled={busy || !categoryId}
        >
          {busy ? (
            <LoaderCircle size={14} aria-hidden="true" className="spin" />
          ) : (
            <FileSpreadsheet size={14} aria-hidden="true" />
          )}
          {busy ? '正在读后台属性…' : '导出该类目属性表'}
        </button>
        {saved ? (
          <button
            className="button"
            type="button"
            onClick={() => void exportSheet()}
            disabled={busy}
            aria-label="重新导出"
          >
            <RefreshCw size={14} aria-hidden="true" />
            重新导出
          </button>
        ) : null}
      </div>

      {error ? <p className="env-check-error">{error}</p> : null}
      {saved ? (
        <p className="quiet-note">
          已导出 {saved.count} 行（其中后台必填 {saved.required} 行）：{saved.path}
          <br />
          把「属性名称 / 填写值 / 后台必填」三列整段粘到商品模板的属性区即可；名称不要改。
        </p>
      ) : null}
    </div>
  );
}
