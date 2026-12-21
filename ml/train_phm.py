"""
预测性维护（PHM）离线实验：异常检测 + 剩余寿命（RUL）预测

目的：验证离线训练与评估链路，输出 public/data/metrics.json（不依赖外部数据）。
方法：
  1) 基于轴承-主轴退化机理生成合成时序（退化指数增长 + 工况扰动 + 传感器噪声）
  2) 滑窗特征工程（均值/标准差/趋势斜率/温振比）
  3) 按设备分组划分训练/测试集，避免同设备数据泄漏
  4) 三模型对比：逻辑回归 / 随机森林 / 梯度提升
产物：public/data/metrics.json（供前端「效果验证」页读取）

运行：python ml/train_phm.py
"""
import json
import os

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import f1_score, mean_absolute_error, precision_score, recall_score, roc_auc_score
from sklearn.model_selection import GroupKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

RNG = np.random.default_rng(20261203)
WIN = 6                 # 滑窗长度（小时）
ANOMALY_HORIZON = 12    # 距失效 <=12h 记为异常
RUL_CAP = 48            # RUL 回归目标上限


def gen_run(run_id, life_h):
    """生成一台设备从健康到失效的完整运行数据"""
    t = np.arange(life_h)
    prog = t / (life_h - 1)
    # 退化曲线：后期指数加速（轴承磨损的典型形态）
    wear = np.exp(2.2 * prog) / np.exp(2.2)
    load = 1.0 + 0.08 * np.sin(2 * np.pi * t / 24) + RNG.normal(0, 0.03, life_h)  # 昼夜工况波动
    vib = (2.1 + 2.8 * wear) * load + RNG.normal(0, 0.25, life_h)
    temp = 52 + 15 * wear + 2.5 * (load - 1) * 10 + RNG.normal(0, 1.2, life_h)
    return run_id, t, vib, temp, life_h


def window_features(run_id, t, vib, temp, life_h):
    rows = []
    for i in range(WIN, len(t) + 1):
        v = vib[i - WIN:i]
        c = temp[i - WIN:i]
        x = np.arange(WIN)
        rows.append([
            run_id,
            i - 1,                                  # 当前时刻
            v.mean(), v.std(),
            np.polyfit(x, v, 1)[0],                 # 振动趋势斜率
            c.mean(), np.polyfit(x, c, 1)[0],       # 温度均值/斜率
            c.mean() / max(v.mean(), 1e-6),         # 温振比
            life_h - (i - 1),                       # 真实剩余寿命（label 用）
        ])
    return rows


def build_dataset(n_runs=40):
    rows = []
    for rid in range(n_runs):
        life_h = int(RNG.integers(120, 201))
        rows += window_features(*gen_run(rid, life_h))
    data = np.array(rows, dtype=float)
    return data


def main():
    data = build_dataset()
    run_ids, rul = data[:, 0], data[:, -1]
    X = data[:, 2:-1]
    y_cls = (rul <= ANOMALY_HORIZON).astype(int)

    # 按设备分组划分，杜绝同设备泄漏
    uniq = np.unique(run_ids)
    rng = np.random.default_rng(7)
    test_runs = set(rng.choice(uniq, size=int(len(uniq) * 0.3), replace=False))
    is_test = np.array([r in test_runs for r in run_ids])
    Xtr, Xte, ytr, yte = X[~is_test], X[is_test], y_cls[~is_test], y_cls[is_test]

    classifiers = {
        "LogisticRegression": make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000, class_weight="balanced")),
        "RandomForest": RandomForestClassifier(n_estimators=300, min_samples_leaf=3, random_state=0, class_weight="balanced"),
        "GradientBoosting": GradientBoostingClassifier(random_state=0),
    }
    cls_results = {}
    opt_results = {}
    for name, model in classifiers.items():
        model.fit(Xtr, ytr)
        proba = model.predict_proba(Xte)[:, 1]
        pred = (proba >= 0.5).astype(int)
        cls_results[name] = {
            "precision": round(precision_score(yte, pred, zero_division=0), 3),
            "recall": round(recall_score(yte, pred, zero_division=0), 3),
            "f1": round(f1_score(yte, pred, zero_division=0), 3),
            "auc": round(roc_auc_score(yte, proba), 3),
        }

        # 效果优化：在训练集上用 GroupKFold 交叉验证预测概率寻优判定阈值，
        # 再固定该阈值评估测试集（测试集不参与阈值选择，避免乐观偏差）
        oof = cross_val_predict(model, Xtr, ytr, cv=GroupKFold(n_splits=5).split(Xtr, ytr, run_ids[~is_test]), method="predict_proba")[:, 1]
        best_th, best_f1 = 0.5, -1
        for th in np.arange(0.10, 0.91, 0.02):
            f1 = f1_score(ytr, (oof >= th).astype(int), zero_division=0)
            if f1 > best_f1:
                best_f1, best_th = f1, float(th)
        pred_opt = (proba >= best_th).astype(int)
        opt_results[name] = {
            "threshold": round(best_th, 2),
            "cv_f1": round(float(best_f1), 3),
            "precision": round(precision_score(yte, pred_opt, zero_division=0), 3),
            "recall": round(recall_score(yte, pred_opt, zero_division=0), 3),
            "f1": round(f1_score(yte, pred_opt, zero_division=0), 3),
        }

    # RUL 回归（只取剩余寿命 <= RUL_CAP 的样本，工业上更关心临近失效段）
    mask_tr = rul[~is_test] <= RUL_CAP
    mask_te = rul[is_test] <= RUL_CAP
    regressors = {
        "Ridge": make_pipeline(StandardScaler(), Ridge()),
        "RandomForestRegressor": RandomForestRegressor(n_estimators=300, min_samples_leaf=2, random_state=0),
        "GradientBoostingRegressor": GradientBoostingRegressor(random_state=0),
    }
    reg_results = {}
    for name, model in regressors.items():
        model.fit(Xtr[mask_tr], rul[~is_test][mask_tr])
        pred = model.predict(Xte[mask_te])
        reg_results[name] = {
            "mae": round(mean_absolute_error(rul[is_test][mask_te], pred), 2),
            "rmse": round(float(np.sqrt(np.mean((pred - rul[is_test][mask_te]) ** 2))), 2),
        }

    best_reg = min(reg_results.items(), key=lambda kv: kv[1]["mae"])[0]
    best_reg_model = regressors[best_reg]
    names = ["振动均值", "振动标准差", "振动趋势", "温度均值", "温度趋势", "温振比"]
    fi = None
    fi_method = None
    if hasattr(best_reg_model, "feature_importances_"):
        vals = best_reg_model.feature_importances_
        fi_method = "树模型分裂增益占比"
        fi = [{"name": n, "value": round(float(v), 3)} for n, v in
              sorted(zip(names, vals), key=lambda x: -x[1])]
    elif hasattr(best_reg_model, "steps") and hasattr(best_reg_model.steps[-1][1], "coef_"):
        coefs = np.abs(best_reg_model.steps[-1][1].coef_)
        total = float(coefs.sum())
        vals = coefs / total if total > 0 else coefs
        fi_method = "标准化回归系数绝对值占比"
        fi = [{"name": n, "value": round(float(v), 3)} for n, v in
              sorted(zip(names, vals), key=lambda x: -x[1])]

    best_cls = max(opt_results.items(), key=lambda kv: kv[1]["f1"])[0]

    out = {
        "dataset": {
            "runs": int(len(uniq)),
            "train_runs": int(len(uniq) - len(test_runs)),
            "test_runs": int(len(test_runs)),
            "samples": int(len(data)),
            "hours_per_run": "120–200h（1h 采样）",
            "anomaly_definition": f"距失效 ≤{ANOMALY_HORIZON}h",
            "split": "按设备分组划分（GroupShuffle），避免同设备数据泄漏",
        },
        "classification": cls_results,
        "classification_tuned": opt_results,
        "regression": reg_results,
        "feature_importance": fi,
        "feature_importance_method": fi_method,
        "best_model": {"classifier": best_cls, "regressor": best_reg},
        "note": "合成数据基于轴承退化机理（指数磨损 + 工况波动 + 传感器噪声），指标用于验证方法链路，不代表真实产线精度。",
    }

    data_dir = os.path.join(ROOT, "public", "data")
    metrics_path = os.path.join(data_dir, "metrics.json")
    os.makedirs(data_dir, exist_ok=True)
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    print("=== 异常检测（距失效<=12h，默认阈值 0.5）===")
    for k, v in cls_results.items():
        print(f"{k:20s} P={v['precision']:.3f} R={v['recall']:.3f} F1={v['f1']:.3f} AUC={v['auc']:.3f}")
    print("\n=== 阈值寻优后（训练集 GroupKFold 选出阈值，测试集评估）===")
    for k, v in opt_results.items():
        print(f"{k:20s} th={v['threshold']:.2f} P={v['precision']:.3f} R={v['recall']:.3f} F1={v['f1']:.3f} (交叉验证 F1={v['cv_f1']:.3f})")
    print("\n=== RUL 回归（<=48h 区间）===")
    for k, v in reg_results.items():
        print(f"{k:26s} MAE={v['mae']:.2f}h RMSE={v['rmse']:.2f}h")
    print(f"\n最优回归模型：{best_reg}")
    if fi:
        print("特征重要性：", ", ".join(f"{x['name']}={x['value']}" for x in fi))
    print("\n已写入 public/data/metrics.json")


if __name__ == "__main__":
    main()
