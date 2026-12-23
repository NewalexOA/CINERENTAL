import { Outlet, NavLink, useLocation } from 'react-router-dom';
import {
  Camera,
  Tags,
  Users,
  FolderKanban,
  ScanBarcode,
  Menu,
  Palette
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { cn } from '../../lib/utils';
import { queryKeys } from '../../lib/queryKeys';
import { ThemeToggle } from '../../design-system/theme/ThemeToggle';
import { healthService } from '../../services/health';
import { useState, useMemo } from 'react';

// Navigation items configuration
const navItems = [
  { href: '/equipment', label: 'Оборудование', icon: Camera },
  { href: '/categories', label: 'Категории', icon: Tags },
  { href: '/clients', label: 'Клиенты', icon: Users },
  { href: '/projects', label: 'Проекты', icon: FolderKanban },
  { href: '/scanner', label: 'Сканер', icon: ScanBarcode },
];

export function MainLayout() {
  // Desktop: pinned open. Mobile: the drawer is visible. Collapsed by default.
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const location = useLocation();

  const { data: health } = useQuery({
    queryKey: queryKeys.app.health(),
    queryFn: healthService.get,
    staleTime: Infinity,
    retry: false,
  });
  const rawVersion = health?.version;
  const versionLabel =
    rawVersion && rawVersion !== 'unknown'
      ? rawVersion.startsWith('v')
        ? `v ${rawVersion.slice(1)}`
        : `v ${rawVersion}`
      : null;

  const closeOnMobile = () => {
    if (typeof window.matchMedia !== 'function') return;
    if (window.matchMedia('(max-width: 767px)').matches) setIsSidebarOpen(false);
  };

  const labelVisibility = cn(
    'hidden whitespace-nowrap',
    isSidebarOpen
      ? 'md:inline'
      : 'md:group-hover:inline md:group-focus-within:inline',
    'max-md:inline'
  );

  const itemAlignment = cn(
    'justify-center px-2',
    isSidebarOpen
      ? 'md:justify-start md:px-3'
      : 'md:group-hover:justify-start md:group-hover:px-3 md:group-focus-within:justify-start md:group-focus-within:px-3',
    'max-md:justify-start max-md:px-3'
  );

  const pageTitle = useMemo(() => {
    const currentPath = location.pathname;

    // Check for exact matches or prefix matches
    const activeItem = navItems.find(item =>
      currentPath === item.href || currentPath.startsWith(item.href + '/')
    );

    if (activeItem) return activeItem.label;

    // Specific overrides if needed
    if (currentPath === '/') return 'Оборудование';
    if (currentPath.startsWith('/bookings')) return 'Бронирования';
    if (currentPath.startsWith('/design-system')) return 'Дизайн-система';

    return 'ACT Rental';
  }, [location.pathname]);

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      {isSidebarOpen && (
        <button
          type="button"
          aria-label="Закрыть меню"
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* The rail keeps its 64 px in the layout; the expanded panel overlays. */}
      <div className="hidden w-16 shrink-0 md:block" aria-hidden="true" />

      {/* Sidebar */}
      <aside
        style={{ width: isSidebarOpen ? 256 : undefined }}
        className={cn(
          'group fixed inset-y-0 left-0 z-40 flex flex-col border-r bg-card',
          'transition-[width,transform,box-shadow] duration-200 ease-in-out',
          'w-16 max-md:w-64 max-md:shadow-xl',
          isSidebarOpen
            ? 'max-md:translate-x-0 md:shadow-xl'
            : 'max-md:-translate-x-full',
          'md:w-16 md:hover:w-64 md:hover:shadow-xl md:focus-within:w-64 md:focus-within:shadow-xl'
        )}
      >
        <div className="flex h-14 items-center justify-between border-b px-4">
          <span className={cn('truncate text-lg font-bold', labelVisibility)}>
            ACT Rental
          </span>
          <button
            type="button"
            aria-label="Меню"
            aria-expanded={isSidebarOpen}
            onClick={(event) => {
              const next = !isSidebarOpen;
              setIsSidebarOpen(next);
              // An unpinned panel must also lose focus, otherwise :focus-within
              // would keep it expanded.
              if (!next) event.currentTarget.blur();
            }}
            className="rounded-md p-1 hover:bg-accent"
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-4">
          <ul className="space-y-1 px-2">
            {navItems.map((item) => (
              <li key={item.href}>
                <NavLink
                  to={item.href}
                  aria-label={item.label}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-3 rounded-md py-2 text-sm font-medium transition-colors',
                      'hover:bg-accent hover:text-accent-foreground',
                      isActive ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'text-muted-foreground',
                      itemAlignment
                    )
                  }
                  onClick={closeOnMobile}
                >
                  <item.icon className="h-4 w-4 shrink-0" />
                  <span className={labelVisibility}>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="space-y-1 border-t p-2">
          {versionLabel && (
            <div
              data-testid="app-version"
              className={cn(
                'px-3 py-1 text-xs font-medium text-muted-foreground',
                labelVisibility
              )}
            >
              {versionLabel}
            </div>
          )}
          <NavLink
            to="/design-system"
            aria-label="Дизайн-система"
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-md py-2 text-sm font-medium transition-colors',
                'hover:bg-accent hover:text-accent-foreground',
                isActive ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
                itemAlignment
              )
            }
            onClick={closeOnMobile}
          >
            <Palette className="h-4 w-4 shrink-0" />
            <span className={labelVisibility}>Дизайн-система</span>
          </NavLink>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="h-14 border-b bg-card flex items-center px-6 justify-between shrink-0">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label="Открыть меню"
              className="rounded-md p-1 hover:bg-accent md:hidden"
              onClick={() => setIsSidebarOpen(true)}
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-lg font-semibold">
              {pageTitle}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <div className="h-8 w-8 rounded-full bg-accent"></div>
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 overflow-auto p-4">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
