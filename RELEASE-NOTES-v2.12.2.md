# Farm CRM v2.12.2

## Fixes
- Fixed Expenses Reports > Petty Cash routing. It now opens the petty cash balance view, not Employees.
- Added dedicated Administration > Generate Discount Code and Administration > Discount Audit pages. Generated codes remain visible after generation; audit data loads directly on its own page.
- Grouped People into Customer Records (Farm Registries and Contact People) and Company Employees (Employees and Attendance).
- Reduced sidebar and floating submenu font sizes to compact typography consistent with earlier releases.
- Preserved ChatGPT-style floating submenus, role-based visibility, custom icon colors, icon hover animation and Mesina Farms branding.

## Version and deployment
- Updated application, About screen, health endpoint, metadata, README and release notes to v2.12.2.
- Fresh-install package. Back up existing CRM data before deployment. Do not run the fresh-install SQL against a production database containing records.
