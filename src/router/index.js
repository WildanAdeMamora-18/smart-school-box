import { createRouter, createWebHistory } from 'vue-router'

import CourierLayout from '../layouts/CourierLayout.vue'
import CourierDashboardView from '../views/courier/CourierDashboardView.vue'
import AddPackageView from '../views/courier/AddPackageView.vue'
import CourierPackagesView from '../views/courier/CourierPackagesView.vue'
import QrView from '../views/courier/QrView.vue'

const routes = [
  {
    path: '/',
    component: CourierLayout,
    children: [
      { path: '', name: 'home', component: CourierDashboardView },
      { path: 'drop/:boxId?', name: 'add-package', component: AddPackageView },
      { path: 'history', name: 'courier-history', component: CourierPackagesView },
      { path: 'qr', name: 'box-qr', component: QrView },
    ],
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

export default router
