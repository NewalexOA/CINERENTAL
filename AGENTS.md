# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## CINERENTAL v0.17.0-beta.1

Cinema equipment rental management system for B2B operations with barcode scanning, inventory tracking, and automated document generation.

**ALWAYS RESPOND IN ENGLISH**

## 📋 Core Working Principles

1. For maximum efficiency, whenever you need to perform multiple independent operations, invoke all relevant tools simultaneously and in parallel.
2. Before you finish, please verify your solution
3. Do what has been asked; nothing more, nothing less.
4. NEVER create files unless they're absolutely necessary for achieving your goal.
5. ALWAYS prefer editing an existing file to creating a new one.
6. NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the User.
7. ADDITIONAL INFO ON PROJECT CAN BE FOUND IN ./docs
8. PROJECT STRUCTURE IS IN ./README.md

## 🚀 Efficient Commands

One CLI command > Multiple tool calls

    1. Pattern Search:
    - rg -n "pattern" --glob '!node_modules/*' instead of multiple Grep calls

    2. File Finding:
    - fd filename or fd .ext directory instead of Glob tool

    3. File Preview:
    - bat -n filepath for syntax-highlighted preview with line numbers

    4. Bulk Refactoring:
    - rg -l "pattern" to FIND the files, then edit each match explicitly
    - NEVER pipe into sed/perl for in-place mass replacement

    5. Project Structure:
    - tree -L 2 directories for quick overview

    6. JSON Inspection:
    - jq '.key' file.json for quick JSON parsing

## 🏗️ Project Stack & Architecture

### Backend

- **FastAPI 0.115.6** - Python web framework with typed decorators
- **Python 3.12** - Main language with strict type hints
- **PostgreSQL** - Primary database with ENUM types
- **Redis** - Caching and session storage
- **SQLAlchemy 2.0.25** - Database ORM with async support
- **pytest + coverage** - Testing framework
- **UV package manager** - Fast dependency resolution
- **Docker** - Containerization with development/production configs

### Frontend (Dual Setup)

- **Legacy Frontend** (`frontend/`): Jinja2 templates + Bootstrap + Vanilla JS (production)
- **New Frontend** (`frontend-react/`): React 18 + TypeScript + Vite + shadcn/ui (migration in progress)
  - Migration status tracked in `MIGRATION_STATUS.md`
  - All major modules completed: clients, categories, equipment, scanner, projects, bookings
  - Currently in stabilization phase before production deployment

### Desktop Launcher (macOS)

- **ACT-Rental Launcher** (`ACT-Rental-Launcher/`): PyQt5 macOS application for managing Docker containers
  - One-click start/stop of the CINERENTAL Docker stack
  - Docker image rebuilding with progress display
  - Database backup/restore functionality
  - Built with py2app for standalone .app bundle

**Development:**

```bash
cd ACT-Rental-Launcher
./run_dev.sh        # Run in development mode
./build_app.sh      # Build standalone .app bundle
```

**Key Implementation Notes:**

- Uses QProcess (not subprocess) for Docker commands to avoid PyQt signal handling conflicts
- UTF-8 encoding required for all file operations (py2app defaults to ASCII)
- LSEnvironment in setup.py configures PATH for Docker CLI access

## 🏛️ Backend Architecture Patterns

### Repository → Service → API Layered Architecture

**Repository Pattern** (backend/repositories/base.py):

    ```python
    class BaseRepository(Generic[ModelType]):
        def __init__(self, session: AsyncSession, model: Type[ModelType]) -> None:
            self.session = session
            self.model = model

        async def get(self, id: Union[int, UUID], include_deleted: bool = False) -> Optional[ModelType]:
            conditions = [self.model.id == id]
            if not include_deleted:
                conditions.append(self.model.deleted_at.is_(None))
            query = select(self.model).where(*conditions)
            result = await self.session.execute(query)
            return result.scalar_one_or_none()

        # commit=False path; legacy default commit=True is a documented exception:
        # see docs/architecture/transaction-boundaries.md
        async def soft_delete(
            self, id: Union[int, UUID], commit: bool = True
        ) -> Optional[ModelType]:
            instance = await self.get(id)
            if instance:
                instance.deleted_at = datetime.now(timezone.utc)
                await self.session.flush()
                await self.session.refresh(instance)
            return instance
    ```

The example shows the `commit=False` path. The default `commit=True`
conditional commit/rollback behavior is a documented legacy exception in
[docs/architecture/transaction-boundaries.md](docs/architecture/transaction-boundaries.md).

**Service Pattern** (backend/services/equipment.py):

    ```python
    class EquipmentService:
        def __init__(self, session: AsyncSession, category_service: Optional[Any] = None):
            self.session = session
            self.repository = EquipmentRepository(session)
            self.booking_repository = BookingRepository(session)
            self.barcode_service = BarcodeService(session)
            # Dependency injection pattern
            from backend.services.category import CategoryService
            self.category_service = category_service or CategoryService(session)
    ```

**API Endpoints with Typed Decorators** (backend/api/v1/endpoints/equipment.py):

This codebase uses custom typed decorators (`typed_get`, `typed_post`, `typed_put`, `typed_delete`, `typed_patch`) that combine routing and response model typing:

    ```python
    @typed_post(equipment_router, '/', response_model=EquipmentResponse, status_code=http_status.HTTP_201_CREATED)
    async def create_equipment_endpoint(
        equipment: EquipmentCreate,
        db: AsyncSession = Depends(get_db),
    ) -> EquipmentResponse:
        service = EquipmentService(db)
        return await service.create_equipment(
            name=equipment.name,
            description=equipment.description,
            category_id=equipment.category_id,
            # ... other params
        )
    ```

**Available Typed Decorators** (backend/api/v1/decorators.py):

- `@typed_get(router, path, ...)` - GET requests
- `@typed_post(router, path, ...)` - POST requests
- `@typed_put(router, path, ...)` - PUT requests
- `@typed_patch(router, path, ...)` - PATCH requests
- `@typed_delete(router, path, ...)` - DELETE requests

These decorators provide type safety and reduce boilerplate compared to standard FastAPI decorators.

### Model Architecture with Mixins

**Base Model with Mixins** (backend/models/equipment.py):

    ```python
    from backend.models.core import Base
    from backend.models.mixins import SoftDeleteMixin, TimestampMixin

    class Equipment(TimestampMixin, SoftDeleteMixin, Base):
        name: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
        status: Mapped[EquipmentStatus] = mapped_column(
            equipment_status_enum,
            default=EquipmentStatus.AVAILABLE,
            nullable=False,
            index=True
        )
        # Relationship with eager loading
        category: Mapped["Category"] = relationship("Category", back_populates="equipment")
    ```

**Mixin Patterns**:

- `TimestampMixin`: Auto-managed created_at/updated_at with timezone support
- `SoftDeleteMixin`: deleted_at field for soft deletion to preserve rental history
- `HasId`: Base ID field with soft delete support

### Business Domain Models

**Equipment Status Workflow**:

- AVAILABLE → RENTED → AVAILABLE (standard rental cycle)
- AVAILABLE → MAINTENANCE → AVAILABLE (maintenance cycle)
- Any status → BROKEN → MAINTENANCE → AVAILABLE (repair cycle)
- Any status → RETIRED (end of life, soft deleted)

**Barcode System**: 11-digit format NNNNNNNNNCC

- 9 digits: auto-incremented with leading zeros
- 2 digits: checksum for validation

**Soft Delete Pattern**: Never hard-delete equipment/clients to preserve rental history

## 🎨 Frontend Architecture

### React Frontend (New - Migration in Progress)

**Tech Stack** (`frontend-react/`):

- React 18 with TypeScript
- Vite for fast development and building
- TanStack Query for server state management
- React Router for routing
- shadcn/ui components (Radix UI + Tailwind CSS)
- React Hook Form + Zod for form validation
- date-fns for date manipulation

**Key Features:**

- Full TypeScript coverage for type safety
- Responsive design with Tailwind CSS
- Reusable component library based on shadcn/ui
- API integration with axios and TanStack Query
- Form validation with Zod schemas
- All major modules completed (see MIGRATION_STATUS.md)

**Development:**

```bash
cd frontend-react
npm run dev  # Starts Vite dev server on port 5173
```

### Legacy Frontend (Production - Vanilla JS)

**Modular JavaScript with Event-Driven Patterns**

**Universal Cart System** (frontend/static/js/universal-cart/):

- **Embedded mode**: Inline cart on project pages
- **Floating mode**: Overlay cart with toggle button
- **Auto-detection**: Embedded if `#universalCartContainer` exists, floating otherwise

    ```javascript
    // frontend/static/js/universal-cart/universal-cart.js
    class UniversalCart {
        constructor(config = {}) {
            this.config = { type: 'equipment_add', maxItems: 100, enableStorage: true, ...config };
            this.items = new Map();
            this.listeners = new Map();
        }

        async addItem(item) {
            const itemKey = this._generateItemKey(item);
            if (this.items.has(itemKey)) {
                const existingItem = this.items.get(itemKey);
                existingItem.quantity += (item.quantity || 1);
            } else {
                this.items.set(itemKey, this._processItem(item));
            }
            this._emit('itemAdded', { key: itemKey, item: processedItem });
            if (this.ui && this.config.autoShowOnAdd) this.ui.show();
        }
    }
    ```

**Project Equipment Modules** (frontend/static/js/project/equipment/):

- Modular ES6 imports/exports
- HID scanner integration with auto-start/stop
- Availability checking with date range validation
- Batch operations with confirmation dialogs

### Integration Patterns

**API Integration** (frontend/static/js/utils/api.js):

    ```javascript
    // Standard async/await with error handling
    const response = await fetch('/api/v1/equipment/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(equipmentData)
    });
    if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.detail || 'Request failed');
    }
    ```

## 💻 Development Commands & Workflows

### Main Development Commands

**Backend Development:**

- `make install` - Create venv, install UV, install dev dependencies
- `make install-test` - Install testing dependencies only
- `make install-prod` - Install production dependencies only
- `make test` - Run full test suite with coverage in Docker
- `make lint` - Run black, isort, flake8, mypy
- `make format` - Auto-format with black + isort
- `make clean` - Remove Python cache files and build artifacts
- `make migrate` - Apply database migrations (alembic upgrade head)
- `make dev` - Build and start development environment
- `make pre-commit` - Run pre-commit hooks on all files
- `make pre-commit-install` - Install pre-commit hooks
- `docker compose up` - Development mode with hot reload
- `docker compose -f docker-compose.prod.yml up` - Production build

**Frontend Development (React):**
- `cd frontend-react && npm run dev` - Start Vite dev server (port 5173)
- `cd frontend-react && npm run build` - Build production bundle
- `cd frontend-react && npm run lint` - Run ESLint
- `./run_new_frontend.sh` - Helper script to run React frontend

**Running Specific Tests:**

    ```bash
    # Run specific test file
    docker compose -f docker-compose.test.yml run --rm test python -m pytest tests/integration/test_equipment.py -v

    # Run tests matching keyword
    docker compose -f docker-compose.test.yml run --rm test python -m pytest -k "test_create_equipment"

    # Run with markers
    docker compose -f docker-compose.test.yml run --rm test python -m pytest -m unit
    docker compose -f docker-compose.test.yml run --rm test python -m pytest -m integration
    ```

### Testing Strategy

- **Unit tests**: Individual functions and services (`@pytest.mark.unit`)
- **Integration tests**: API endpoints with test database (`@pytest.mark.integration`)
- **Coverage**: Required for backend/ directory with HTML reports in `htmlcov/`
- **Async tests**: Uses `pytest-asyncio` with auto mode
- **Test factories**: Factory Boy for test data generation

### Migration Workflow

    ```bash
    # Create new migration
    alembic revision -m "description"

    # Apply migrations
    alembic upgrade head

    # Rollback last migration
    alembic downgrade -1

    # Check migration history
    alembic history

    # Future migrations (staged)
    # migrations/versions/future/ → migrations/versions/ → alembic upgrade head
    ```

## 🎯 Business Logic & Domain Knowledge

### Equipment Rental Workflow

1. **Equipment Creation**: Auto-barcode generation or custom validation
2. **Availability Checking**: Conflict detection with date range overlap
3. **Booking Creation**: Equipment status → RENTED, quantity tracking
4. **Return Process**: Status → AVAILABLE, equipment condition check
5. **Maintenance Cycle**: MAINTENANCE status blocks bookings

### Pricing Model

- **Daily Rate Calculation**: 1% of replacement cost per day
- **Quantity Support**: Equipment without serial numbers (cables, consumables)
- **Fractional Days**: Hourly rentals calculated as decimal days

### Document Generation

- **Contracts**: Jinja2 templates with equipment lists
- **Handover Acts**: Print-ready PDF generation
- **Integration**: Automatic triggering from booking confirmations

### Barcode Scanning Integration

**Scanner Workflow**:

1. HID scanner sends barcode data as keyboard input
2. JavaScript captures input in designated field
3. Real-time equipment lookup via API
4. Visual feedback and cart integration

## ✅ Code Quality Standards

**All code must pass without errors - code must be ✅ CLEAN!**

### Mandatory Rules

- **Type Hints**: All function parameters and returns typed
- **Error Handling**: Explicit exception handling with custom exception classes
- **Validation**: Pydantic schemas for all API requests/responses
- **Soft Deletes**: Use soft_delete() method, never hard delete
- **Business Exceptions**: Use custom exception classes (ValidationError, BusinessError, NotFoundError)

### Exception Handling Pattern

    ```python
    try:
        equipment = await service.get_equipment(equipment_id)
        return await service.update_equipment(equipment_id, **data)
    except NotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except BusinessError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    ```

### Database Query Patterns

**Relationship Loading**:

    ```python
    async def _load_equipment_with_category(self, equipment: Equipment) -> Equipment:
        stmt = (
            select(Equipment)
            .filter(Equipment.id == equipment.id)
            .options(joinedload(Equipment.category))
        )
        result = await self.session.execute(stmt)
        return result.unique().scalar_one()
    ```

**Pagination with fastapi-pagination**:

    ```python
    equipment_query = await equipment_service.get_equipment_list_query(
        status=status, category_id=category_id, query=query
    )
    result = await paginate(db, equipment_query, params)
    ```

## 🔧 Configuration & Environment

### Development vs Production

**Development** (`docker-compose.yml`):

- Hot reload with volume mounts
- Debug logging enabled
- CORS origins: localhost
- Single worker

**Production** (`docker-compose.prod.yml`):

- Multi-stage Docker builds
- Environment-based config validation
- Multiple uvicorn workers
- SSL/TLS ready

### Environment Variables

**Critical Settings**:

- `SECRET_KEY` - JWT token security
- `POSTGRES_*` - Database connection
- `REDIS_HOST` - Cache connection
- `DEBUG` - Enable development features
- `ALLOWED_HOSTS` - Security whitelist

## 🐛 Debugging & Troubleshooting

### Common Development Issues

1. **Migration Conflicts**: Check `migrations/versions/future/` for staged migrations
2. **Import Loops**: Use TYPE_CHECKING for relationship imports
3. **Session Management**: Always use dependency injection for AsyncSession
4. **Soft Delete Queries**: Remember to add `deleted_at.is_(None)` filters
5. **Frontend Integration**: Universal Cart requires proper container detection

### Logging Patterns

    ```python
    from loguru import logger

    logger.info(f"Creating equipment: {equipment.name}")
    logger.error(f"Equipment creation failed: {error}")
    logger.debug(f"Equipment repository query: {query}")
    ```

### Testing Debugging

    ```bash
    # Run specific test
    docker compose -f docker-compose.test.yml run --rm test python -m pytest tests/integration/test_equipment.py -v

    # Run with keyword filter
    docker compose -f docker-compose.test.yml run --rm test python -m pytest -k "test_create_equipment"
    ```

## 🚨 Security & Compliance

### Authentication & Authorization

- **JWT Tokens**: Secure API authentication
- **Input Validation**: Pydantic schemas validate all external data
- **SQL Injection**: SQLAlchemy ORM prevents injection attacks
- **CORS**: Configured for specific origins only

### Data Protection

- **Soft Deletes**: Preserve audit trail for compliance
- **Environment Secrets**: Never commit API keys or tokens
- **Database Backups**: Automated backup scripts in `scripts/`

## 📊 Performance Optimization

### Database Optimization

- **Indexes**: All foreign keys and search fields indexed
- **Relationship Loading**: Use `joinedload()` to prevent N+1 queries
- **Pagination**: fastapi-pagination for large datasets
- **Connection Pooling**: SQLAlchemy async connection pool

### Frontend Optimization

- **Module Loading**: Import only required modules
- **Event Debouncing**: Search inputs debounced to prevent API spam
- **localStorage**: Universal Cart state persistence
- **Lazy Loading**: Equipment details loaded on demand

---

## 🌟 Key Integration Points

### Barcode Scanner → Equipment Lookup → Cart Integration

    ```javascript
    // HID scanner input → API lookup → Universal Cart
    async function handleBarcodeInput(barcode) {
        const equipment = await searchEquipmentByBarcode(barcode);
        if (equipment && window.universalCart) {
            await window.universalCart.addItem(equipment);
        }
    }
    ```

### Service → Repository → Database Transaction Pattern

    ```python
    async def create_booking_endpoint(booking: BookingCreate, db: AsyncSession):
        booking_service = BookingService(db)
        try:
            # Composite scenario: service and repository only flush
            created = await booking_service.create_booking(
                client_id=booking.client_id,
                equipment_id=booking.equipment_id,
                start_date=booking.start_date,
                end_date=booking.end_date,
                total_amount=float(booking.total_amount),
                deposit_amount=float(booking.total_amount) * 0.2,
                commit=False,
            )
            response = await _booking_to_response(created, db)

            # Scenario boundary owns the single transaction
            await db.commit()
            return response
        except Exception:
            await db.rollback()
            raise
    ```

Rule: repositories read, write, and `flush`; they do not call `commit` or
`rollback`. The scenario boundary (service or HTTP handler) performs one
`commit` on success and `rollback` on error paths that can follow a write;
pre-write validation errors that made no writes may return without an explicit
rollback (the request-scoped session is closed afterwards). Methods
participating in a composite scenario accept `commit: bool = True`; with
`commit=False` they only `flush` (and `refresh`), never `commit` or `rollback`,
and the caller owns the transaction. See
[docs/architecture/transaction-boundaries.md](docs/architecture/transaction-boundaries.md)
for the full rule, matrix of owners, and exception list.

Explicit exceptions/debt kept by current code:

- `BaseRepository.create/update/delete/soft_delete` and
  `BookingRepository.update` keep default `commit=True` for simple CRUD
  callers; composite flows pass `commit=False`.
- `GlobalBarcodeSequenceRepository.increment_sequence`
  (`backend/repositories/global_barcode.py:64`) commits the barcode sequence.
- `ScanSessionRepository.clean_expired`
  (`backend/repositories/scan_session.py:122-124`) owns its transaction by
  decision B4.
- `EquipmentService.regenerate_barcode` (`backend/services/equipment.py:599`)
  performs a direct commit on the session.
- `POST /api/v1/bookings/batch` and `POST /projects/` with bookings commit
  per item and keep partial success.

See [docs/architecture/transaction-boundaries.md](docs/architecture/transaction-boundaries.md)
for the full rule, matrix of owners, and exception list.

---

## 📝 Git Commit Style Guide

Follow conventional commits format for all commit messages:

### Commit Message Format

```text
type: subject

body
```

### Types

- `feat`: A new feature
- `fix`: A bug fix
- `docs`: Documentation only changes
- `style`: Changes that do not affect the meaning of the code
- `refactor`: A code change that neither fixes a bug nor adds a feature
- `perf`: A code change that improves performance
- `test`: Adding missing tests or correcting existing tests
- `chore`: Changes to the build process or auxiliary tools

### Subject Rules

- Use imperative, present tense: "change" not "changed" nor "changes"
- Don't capitalize first letter
- No dot (.) at the end
- Maximum 72 characters

### Body

- Separate subject from body with a blank line
- Use bullet points for multiple line items
- Wrap each line at 72 characters
- Explain what and why vs. how
- Make description as detailed as possible

### Examples

```bash
# Single-line commit
git commit -m "feat: add user authentication"

# Multi-line commit using ANSI-C quoting
git commit -m $'feat: implement chat history export\n\n- Add CSV export functionality\n- Include message timestamps\n- Support date range filtering'
```

---

## Important Notes

### Target Users & Workflows

- **Rental Managers**: Project planning, equipment allocation, client management
- **Warehouse Staff**: Equipment check-in/out, barcode scanning, status updates
- **Booking Coordinators**: Availability checking, conflict resolution, document generation

### Critical Business Rules

- **Rental History Preservation**: Never hard-delete equipment or bookings
- **Equipment Uniqueness**: Serial numbers identify individual items, non-serialized items support quantities
- **Status Transitions**: Equipment can only be RENTED through active bookings
- **Availability Logic**: Overlapping date ranges block bookings for serialized equipment

---

**Version**: v0.16.0-beta.2
**Last Updated**: 2025-01-25
**Architecture**: Repository-Service-API with Universal Frontend Modules + React Migration
