---
name: threejs-controls
description: Camera controls and table interaction for Card Wars v3 3D scene using custom React Three Fiber CameraRig (without @react-three/drei). Enforces discrete camera layers, swipes/WASD, right-click card zoom, table center anchoring, frameloop="demand" invalidation, and non-interference with card drag-and-drop.
---

# Three.js Controls — Card Wars v3

Руководство по управлению камерой и манипуляциям в 3D-сцене карточного стола на **React Three Fiber** (собственный `CameraRig`, без `@react-three/drei`) в соответствии со спецификацией [docs/UI-3D.md](../../docs/UI-3D.md) и скиллом [r3f-best-practices](../r3f-best-practices/SKILL.md).

---

## 1. Разделение управления: Мышь vs Карты (Критично)

В Card Wars интерактивность на столе строго разделена между игровыми действиями и камерой:

* **Левая кнопка мыши (ЛКМ) / тап:** зарезервирована **исключительно** под игровые действия:
  - Drag-and-drop карты из руки в зону стола.
  - Зажатие (650 мс) по карте на поле для флюпа; короткий тап — осмотр карты (вне драга/таргетинга).
  - Выбор целей для заклинаний, флюпов и способностей героя.
* **Правая кнопка мыши (ПКМ) / долгое зажатие (когда драг недоступен):** открывает модальное окно осмотра карты/героя (`CardZoomModal`), камеру не вращает.
* **Камера (`CameraRig` в `Scene.tsx`):** переключение дискретных слоёв (`player` ↔ `combat` ↔ `top`) свайпом вверх/вниз или `W/S`, переключение игроков свайпом влево/вправо или `A/D`, колесо мыши — зум, `Space` — домой, `F` — follow, `H` — скрыть/показать руку, `V` — watchMode. Якорь стола зафиксирован в `(0, 0, 0)`.

```tsx
// @react-three/drei в проекте не установлен — используется собственный CameraRig
// с cameraSnap.ts (interpolateCameraPose) и cameraTrauma.ts (с учётом prefers-reduced-motion).
```

---

## 2. Согласование с `frameloop="demand"`

В проекте используется режим энергосбережения `frameloop="demand"`:
- Компонент `<OrbitControls>` из `@react-three/drei` автоматически слушает события `change` контроллера и запрашивает перерисовку через `invalidate()`, пока работает демпфирование (`enableDamping`).
- **Запрещено** создавать ручной непрерывный `requestAnimationFrame`-цикл в обход R3F.
- При программной анимации камеры (например, поворот к активному игроку) обязательно вызывать `invalidate()` в `useFrame`:

```tsx
import { useThree, useFrame } from '@react-three/fiber';

export function CameraRig() {
  const invalidate = useThree((state) => state.invalidate);
  
  useFrame((_, delta) => {
    if (isTransitioning) {
      // Плавная интерполяция позиции/вращения
      invalidate(); // Запрос следующего кадра при demand-рендере
    }
  });
  
  return null;
}
```

---

## 3. Предотвращение конфликтов (Raycasting & Event Propagation)

- При клике и перетаскивании карт обязательно вызывать `e.stopPropagation()`, чтобы событие указателя не триггерило посторонние объекты стола.
- На плоскости стола и декоративном окружении отключать перехват луча: `raycast={null}`.
