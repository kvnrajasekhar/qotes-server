# Qotes API Contract & Response Specification

**Version:** 1.0  
**Date:** September 25, 2026  
**Base URL:** `https://api.qotes.com`  
**Document Owner:** K.V.N. Rajasekhar (Qotes Eng. Team head)

---

## 1. Standard Response Envelope

### 1.1 Success Response

All successful API responses follow this standard envelope format:

```typescript
{
  success: true;
  statusCode: number;
  message: string;
  data: T;
  meta?: {
    cursor?: string;
    hasMore?: boolean;
    total?: number;
    page?: number;
    limit?: number;
  };
}
```

**Example Success Response**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quote retrieved successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011",
    "text": "The only way to do great work is to love what you do.",
    "author": "Steve Jobs",
    "creator": "507f1f77bcf86cd799439012",
    "category": "Motivation",
    "hashtags": ["work", "passion", "success"],
    "likes": 42,
    "saves": 15,
    "requotes": 8,
    "reactions": {
      "insightful": 12,
      "empowering": 18,
      "resonant": 8,
      "artistic": 2,
      "clap": 2
    },
    "isRequote": false,
    "createdAt": "2026-09-25T10:30:00.000Z"
  },
  "meta": {
    "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
    "hasMore": true,
    "total": 150
  }
}
```

### 1.2 Failure Response

All error responses follow this standard envelope format:

```typescript
{
  success: false;
  statusCode: number;
  message: string;
  errors?: Array<{
    field: string;
    message: string;
  }>;
}
```

**Example Failure Response**:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Validation failed",
  "errors": [
    {
      "field": "text",
      "message": "Quote text must be between 10 and 500 characters"
    },
    {
      "field": "hashtags",
      "message": "Maximum 5 hashtags allowed"
    }
  ]
}
```

### 1.3 HTTP Status Codes

| Code | Description           | Usage                                             |
| ---- | --------------------- | ------------------------------------------------- |
| 200  | OK                    | Successful GET, PUT, PATCH requests               |
| 201  | Created               | Successful POST request creating resource         |
| 204  | No Content            | Successful DELETE request                         |
| 400  | Bad Request           | Invalid request parameters or validation errors   |
| 401  | Unauthorized          | Missing or invalid authentication token           |
| 403  | Forbidden             | Valid authentication but insufficient permissions |
| 404  | Not Found             | Resource not found                                |
| 409  | Conflict              | Resource already exists or conflicts with state   |
| 422  | Unprocessable Entity  | Semantic errors in request                        |
| 429  | Too Many Requests     | Rate limit exceeded                               |
| 500  | Internal Server Error | Unexpected server error                           |
| 503  | Service Unavailable   | Service temporarily unavailable                   |

---

## 2. Authentication

### 2.1 Register

**Endpoint**: `POST /auth/signup`  
**Authentication**: None  
**Rate Limit**: 3 requests per minute

**Request Body**:

```typescript
{
  username: string;        // Required, 3-20 characters, alphanumeric
  email: string;          // Required, valid email format
  password: string;       // Required, at least 8 characters, max 72 UTF-8 bytes
  firstName?: string;     // Optional, max 50 characters
  lastName?: string;      // Optional, max 50 characters
  bio?: string;           // Optional, max 200 characters
  avatar?: File;          // Optional, image file (multipart/form-data)
}
```

**Success Response (201)**:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "User registered successfully",
  "data": {}
}
```

**Error Responses**:

- `400`: Validation errors in request fields
- `409`: Username or email already exists

### 2.2 Login

**Endpoint**: `POST /auth/login`  
**Authentication**: None  
**Rate Limit**: 5 requests per minute

**Request Body**:

```typescript
{
  identifier: string; // Required, username or email
  password: string; // Required, user password
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login successful",
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "userId": "507f1f77bcf86cd799439011"
  }
}
```

**Headers**:

```
Set-Cookie: refreshToken=...; HttpOnly; Secure; Max-Age=604800; Path=/
```

**Error Responses**:

- `400`: Invalid request format
- `401`: Invalid credentials
- `429`: Too many login attempts

### 2.3 Refresh Token

**Endpoint**: `POST /auth/refresh`  
**Authentication**: Refresh token (httpOnly cookie)  
**Rate Limit**: 10 requests per minute

Login and refresh issue access tokens valid for 15 minutes. A refresh token
expires after seven days and is replaced on successful refresh. Each refresh
token can be used once. A new login replaces the previous Redis-backed session.

**Request Headers**:

```
Cookie: refreshToken=...
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token refreshed successfully",
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**Error Responses**:

- `401`: Invalid or expired refresh token
- `429`: Too many refresh attempts

### 2.4 Logout

**Endpoint**: `POST /auth/logout`  
**Authentication**: Bearer JWT (access token)  
**Rate Limit**: None

**Request Headers**:

```
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
Cookie: refreshToken=...
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged out successfully",
  "data": {}
}
```

**Headers**:

```
Set-Cookie: refreshToken=; HttpOnly; Secure; Max-Age=0; Path=/
```

Logout revokes the current session's access and refresh tokens. HTTP and new
Socket.IO connections reject revoked tokens. Connected sockets recheck
authentication on incoming events and on a 15-second interval. A repeated
logout with the revoked bearer token returns `401`.

### 2.5 Forgot Password

**Endpoint**: `POST /auth/forgot-password`  
**Authentication**: None  
**Rate Limit**: 3 requests per minute

**Request Body**:

```typescript
{
  email: string; // Required, valid email format
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "If an account exists, a password reset link will be sent.",
  "data": {}
}
```

### 2.6 Reset Password

**Endpoint**: `POST /auth/forgotpassword/:userId/:token`  
**Authentication**: None  
**Rate Limit**: 3 requests per minute

**Request Parameters**:

- `userId`: User ID from reset email
- `token`: Reset token from email

**Request Body**:

```typescript
{
  newPassword: string; // Required, at least 8 characters, max 72 UTF-8 bytes
  cnfPassword: string; // Required, must match newPassword
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Password reset successful",
  "data": {}
}
```

---

## 3. Quotes

### 3.1 Create Quote

**Endpoint**: `POST /quote`  
**Authentication**: Bearer JWT  
**Rate Limit**: 10 requests per minute

**Request Headers**:

```
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

**Request Body**:

```typescript
{
  text?: string;              // Originals: 10–500 characters. Requote commentary: 0–500.
  author?: string;            // Optional, default "Anonymous"
  category?: string;          // Optional, pre-defined category
  hashtags?: string[];        // Optional, max 5 hashtags
  taggedUsers?: string[];     // Optional, array of user IDs to mention
  isRequote?: boolean;        // Optional, default false
  parentQuoteId?: string;     // Required if isRequote is true
}
```

Quote text is trimmed before validation. Hashtags accept up to five tags of
1–24 letters, digits, or underscores, optionally prefixed with `#`. When
`QUOTE_BLOCKED_TERMS` is configured, quote text rejects matching whole words or
phrases with `400`. Creating an original quote or changing its text returns
`409` if it matches, or is at least 85% similar by character trigrams to, one
of the same creator’s 100 most recent originals.

**Success Response (201)**:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Quote created successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011",
    "text": "The only way to do great work is to love what you do.",
    "author": "Steve Jobs",
    "creator": "507f1f77bcf86cd799439012",
    "category": "Motivation",
    "hashtags": ["work", "passion"],
    "likes": 0,
    "saves": 0,
    "requotes": 0,
    "reactions": {},
    "isRequote": false,
    "createdAt": "2026-09-25T10:30:00.000Z"
  }
}
```

**Error Responses**:

- `400`: Validation errors or missing required fields
- `401`: Invalid authentication token
- `404`: Parent quote not found (for requotes)
- `409`: Original quote is too similar to a recent original by this creator

### 3.2 Get Quote by ID

**Endpoint**: `GET /quote/:id`  
**Authentication**: Optional Bearer JWT (guest reads allowed)
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `id`: Quote ID

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quote retrieved successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011",
    "text": "The only way to do great work is to love what you do.",
    "author": "Steve Jobs",
    "creator": {
      "_id": "507f1f77bcf86cd799439012",
      "username": "stevejobs",
      "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg"
    },
    "category": "Motivation",
    "hashtags": ["work", "passion"],
    "likes": 42,
    "saves": 15,
    "requotes": 8,
    "reactions": {
      "insightful": 12,
      "empowering": 18,
      "resonant": 8,
      "artistic": 2,
      "clap": 2
    },
    "isRequote": false,
    "createdAt": "2026-09-25T10:30:00.000Z"
  }
}
```

**Error Responses**:

- `404`: Quote not found

### 3.3 Get All Quotes (Paginated)

**Endpoint**: `GET /quote`  
**Authentication**: Optional Bearer JWT (guest reads allowed)
**Rate Limit**: 30 requests per minute

The response returns `data.quotes` and `data.pagination`. Results sort by
creation time and quote ID, both descending. `total` counts all visible
quotes before the cursor is applied.

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 20, max 100
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quotes retrieved successfully",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": "507f1f77bcf86cd799439012",
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true,
      "total": 150
    }
  }
}
```

### 3.4 Update Quote

**Endpoint**: `PATCH /quote/:id`  
**Authentication**: Bearer JWT  
**Rate Limit**: 10 requests per minute

**Request Parameters**:

- `id`: Quote ID

**Request Body**:

```typescript
{
  text?: string;          // Optional, 10-500 characters
  author?: string;        // Optional
  category?: string;      // Optional
  hashtags?: string[];    // Optional, max 5 hashtags
  isHiddenBySystem?: boolean; // Optional (admin only)
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quote updated successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011",
    "text": "Updated quote text",
    "author": "Steve Jobs",
    "creator": "507f1f77bcf86cd799439012",
    "category": "Motivation",
    "hashtags": ["work", "passion"],
    "likes": 42,
    "saves": 15,
    "requotes": 8,
    "reactions": {
      "insightful": 12,
      "empowering": 18,
      "resonant": 8,
      "artistic": 2,
      "clap": 2
    },
    "isRequote": false,
    "createdAt": "2026-09-25T10:30:00.000Z"
  }
}
```

**Error Responses**:

- `400`: Validation errors
- `401`: Invalid authentication token
- `403`: Not authorized to update this quote
- `404`: Quote not found
- `409`: Updated text is too similar to a recent original by this creator

### 3.5 Delete Quote

**Endpoint**: `DELETE /quote/:id`  
**Authentication**: Bearer JWT  
**Rate Limit**: 10 requests per minute

**Request Parameters**:

- `id`: Quote ID

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quote deleted successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011"
  }
}
```

**Error Responses**:

- `401`: Invalid authentication token
- `403`: Not authorized to delete this quote
- `404`: Quote not found

Deleting a quote also hides its requotes and all descendants, so they no longer appear in
feeds or user requote lists.

### 3.6 Get User Quotes

**Endpoint**: `GET /quote/me`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 20, max 100
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User quotes retrieved successfully",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": "507f1f77bcf86cd799439012",
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true,
      "total": 45
    }
  }
}
```

---

## 4. Feeds

### 4.1 Global Feed

**Endpoint**: `GET /feed/global`  
**Authentication**: Optional Bearer JWT (guest reads allowed)
**Rate Limit**: 30 requests per minute

`GET /feed` is a compatibility alias and shares the same rate limit. Feed
routes accept an optional `category` query parameter for an exact,
case-insensitive category match.

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 10, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Quotes retrieved successfully",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": {
          "_id": "507f1f77bcf86cd799439012",
          "username": "stevejobs",
          "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg"
        },
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true
    }
  }
}
```

### 4.2 Following Feed

**Endpoint**: `GET /feed/following`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 10, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Feed loaded",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": {
          "_id": "507f1f77bcf86cd799439012",
          "username": "stevejobs",
          "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg"
        },
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true
    }
  }
}
```

### 4.3 Discover Feed

**Endpoint**: `GET /feed/discover`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 10, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Discover feed loaded",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": {
          "_id": "507f1f77bcf86cd799439012",
          "username": "stevejobs",
          "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg"
        },
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true
    }
  }
}
```

### 4.4 User Quotes Feed

**Endpoint**: `GET /feed/q/:targetuserId`  
**Authentication**: Optional Bearer JWT (guest reads allowed)
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `targetuserId`: Target user ID

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 10, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User quotes retrieved successfully",
  "data": {
    "quotes": [
      {
        "_id": "507f1f77bcf86cd799439011",
        "text": "The only way to do great work is to love what you do.",
        "author": "Steve Jobs",
        "creator": {
          "_id": "507f1f77bcf86cd799439012",
          "username": "stevejobs",
          "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg"
        },
        "category": "Motivation",
        "hashtags": ["work", "passion"],
        "likes": 42,
        "saves": 15,
        "requotes": 8,
        "reactions": {
          "insightful": 12,
          "empowering": 18,
          "resonant": 8,
          "artistic": 2,
          "clap": 2
        },
        "isRequote": false,
        "createdAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
      "hasMore": true
    }
  }
}
```

---

### Quote viewer state and echoes

Quote detail, feeds, search, bookmarks, user requotes, and create/update responses use the same
quote serializer. Creators expose only public identity fields; historical image fields are omitted.
The five canonical reaction counts are always present. Guests receive `userReaction: null`,
`isSaved: false`, and `echoId: null`. Signed-in state belongs to the requesting viewer.

An echo preserves its own `_id`, creator, text/commentary, and immediate `parentQuoteId`, and adds:

- `parent`: the original non-echo quote with its public creator, reaction counts and its own
  viewer state, or `null` if the original cannot be exposed.
- `parentUnavailable`: `false` when the original is returned, otherwise `true`.

Echoes of echoes resolve to the original without recursively nesting response objects.
Originals hidden by moderation, belonging to banned accounts, or blocked in either direction
are never embedded. Missing originals and cyclic ancestry also return the unavailable state.
Ancestry resolution is bounded at 20 parents; deeper legacy chains return the same state.
Clients must render an unavailable-original state when `parentUnavailable` is true instead
of treating absent original content as an empty quote. The echo's own visible commentary remains intact.

Public reads are `GET /feed` (alias `/feed/global`), `GET /feed/q/:targetuserId`,
`GET /quote`, and `GET /quote/:id`, alongside the existing public profile/search/comment reads.
A supplied invalid, expired, banned or revoked bearer token is rejected with 401; it does not
silently fall back to guest access. Following/Discover feeds, `GET /quote/me`, and all writes
remain authenticated.

Banned creators are excluded from quote/feed/bookmark queries before pagination; banned profiles,
profile feeds and social-graph targets return 404. Banned accounts are omitted from suggestions,
reaction-user lists, Activity lists and unread counts. Private block-management rows retain only an
unavailable-account placeholder when their target is banned. Private exclusion labels do not expose
banned accounts or hidden/banned/blocked quote text. REST and socket unread counts use the same rule.
Historical aggregate reaction/comment counters are not rewritten by these read filters.

## 5. Reactions

The authoritative reaction types are `insightful`, `empowering`, `resonant`,
`artistic`, and `clap`. These keys are used in quote `reactions` counts and
reaction `breakdown` responses. Unsupported type values return `400`.

### 5.1 Toggle Reaction

**Endpoint**: `POST /reaction/:quoteId/toggle`  
**Authentication**: Bearer JWT  
**Rate Limit**: 20 requests per minute

**Request Parameters**:

- `quoteId`: Quote ID

**Request Body**:

```typescript
{
  type: 'insightful' | 'empowering' | 'resonant' | 'artistic' | 'clap';
}
```

The endpoint toggles the authenticated user's reaction: selecting the current
type removes it, while selecting another type switches the existing reaction.
Send an `Idempotency-Key` header (8–128 characters) for each user intent and
reuse that key on retries. The first response is atomically stored and replayed
for the same user, quote, key, and reaction type. Reusing the key with a
different reaction type returns `409`.

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reaction updated successfully",
  "data": {
    "quoteId": "507f1f77bcf86cd799439011",
    "userReaction": "insightful",
    "action": "added",
    "breakdown": {
      "insightful": 12,
      "empowering": 19,
      "resonant": 8,
      "artistic": 2,
      "clap": 2
    },
    "total": 43
  }
}
```

**Error Responses**:

- `400`: Invalid reaction type or action
- `401`: Invalid authentication token
- `409`: Idempotency key reused with a different reaction type
- `429`: Too many requests
- `404`: Quote not found

### 5.2 Get Reaction Breakdown

**Endpoint**: `GET /reaction/:quoteId`  
**Authentication**: None (public)  
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `quoteId`: Quote ID

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reaction breakdown retrieved",
  "data": {
    "quoteId": "507f1f77bcf86cd799439011",
    "breakdown": {
      "insightful": 12,
      "empowering": 18,
      "resonant": 8,
      "artistic": 2,
      "clap": 2
    },
    "total": 42
  }
}
```

### 5.3 Get Reaction Users

**Endpoint**: `GET /reaction/:quoteId/users`  
**Authentication**: Optional Bearer JWT (when signed in, blocked users are omitted)
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `quoteId`: Quote ID

**Request Query Parameters**:

```typescript
{
  type?: 'insightful' | 'empowering' | 'resonant' | 'artistic' | 'clap';
  cursor?: string;    // Optional, opaque cursor from the previous page
  limit?: number;     // Optional, default 20, range 1-100
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Reaction users retrieved",
  "data": {
    "users": [
      {
        "_id": "507f1f77bcf86cd799439012",
        "username": "stevejobs",
        "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg",
        "type": "insightful",
        "reactedAt": "2026-09-25T10:35:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJjcmVhdGVkQXQiOiIyMDI2LTA5LTI1VDEwOjM1OjAwLjAwMFoiLCJfaWQiOiI1MDdmMWY3N2JjZjg2Y2Q3OTk0MzkwMTIifQ==",
      "hasMore": true,
      "total": 42
    }
  }
}
```

---

`GET /reaction/:quoteId` returns only aggregate counts. Use the `/users`
route for the cursor-paginated, optionally type-filtered reactor list.

## 6. Bookmarks

All routes require a Bearer JWT. The server creates the private `Bookmarks`
collection on first use. Its `isDefault` field is `true`. Use `default` or
the owned collection's `_id` wherever `:id` appears. Unknown collections
and collections owned by another user return `404`.

| Method and path                           | Success | Response `data`                                                                                                                          |
| ----------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /collections`                        | `200`   | `{ collections, total }`. Each collection includes `_id`, `name`, `description`, `isPrivate`, `isDefault`, `itemCount`, and `createdAt`. |
| `GET /collections/:id/items?cursor&limit` | `200`   | `{ items: Quote[], pagination: { cursor, hasMore } }`                                                                                    |
| `POST /collections/:id/items`             | `201`   | `{ collectionId, quoteId, addedAt }`                                                                                                     |
| `DELETE /collections/:id/items/:quoteId`  | `200`   | `{ collectionId, quoteId }`                                                                                                              |

Send `{ "quoteId": "..." }` to save a quote. Saving the same quote to the
same collection returns `409`. A missing quote or bookmark returns `404`.
Saving a blocked user's quote returns `403`. Quote items are ordered by
when they were saved, most recent first. `limit` defaults to 20 and accepts
integers from 1 to 100. Pass the opaque `pagination.cursor` as the next
request's `cursor`. The final page returns `cursor: null`.

---

## 7. Social

### 7.1 Set Follow State

**Endpoint**: `POST /user/:id/follow`  
**Authentication**: Bearer JWT  
**Rate Limit**: 20 requests per minute

`POST /user/follow/:id` is a compatibility alias with the same response and
rate limit. Send a required JSON body `{ "followed": true }` to follow or
`{ "followed": false }` to unfollow. Repeating the same desired state preserves
that state, counters, and Activity notices. Missing/non-boolean `followed` returns 400.
`followerCount` belongs to the target and `followingCount` to the authenticated user.
Clients that previously sent an empty toggle request must update with this server.

**Request Parameters**:

- `id`: Target user ID

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User followed successfully",
  "data": {
    "followed": true,
    "followerCount": 123,
    "followingCount": 45
  }
}
```

**Error Responses**:

- `400`: Cannot follow yourself
- `401`: Invalid authentication token
- `404`: User not found

### 7.2 Get User Followers

**Endpoint**: `GET /user/:userId/followers`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `userId`: Target user ID

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 20, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Followers fetched",
  "data": {
    "users": [
      {
        "_id": "507f1f77bcf86cd799439012",
        "username": "stevejobs",
        "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg",
        "isFollowing": true,
        "followedAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMiIsImZvbGxvd2VkQXQiOiIyMDI2LTA5LTI1VDEwOjMwOjAwLjAwMFoifQ==",
      "hasMore": true,
      "total": 123
    }
  }
}
```

### 7.3 Get User Following

**Endpoint**: `GET /user/:userId/following`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `userId`: Target user ID

**Request Query Parameters**:

```typescript
{
  cursor?: string;     // Optional, pagination cursor
  limit?: number;     // Optional, default 20, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Following fetched",
  "data": {
    "users": [
      {
        "_id": "507f1f77bcf86cd799439013",
        "username": "billgates",
        "avatarUrl": "https://cdn.qotes.com/avatars/billgates.jpg",
        "isFollowing": true,
        "followedAt": "2026-09-25T10:30:00.000Z"
      }
    ],
    "pagination": {
      "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMyIsImZvbGxvd2VkQXQiOiIyMDI2LTA5LTI1VDEwOjMwOjAwLjAwMFoifQ==",
      "hasMore": true,
      "total": 45
    }
  }
}
```

### 7.4 User Preferences

**Endpoints**: `GET /user/:id/preferences`, `POST /user/:id/preferences`  
**Authentication**: Bearer JWT  
**Rate Limit**: 10 requests per minute

**Request Parameters**:

- `id`: User ID (must match authenticated user)

Both endpoints are limited to the authenticated user's own ID. The GET response
always includes all three arrays, defaulting to empty arrays for existing users.
POST merges by field: each supplied array replaces that array, omitted arrays
remain unchanged, and an empty array clears that field.

The Global, Following, and Discover feeds apply these choices alongside
existing `POST /preferences/not-interested` exclusions. Author entries can
be creator IDs or attributed author names. Matching for categories,
attributed names, and tags is case-insensitive. Tags can include a leading
`#`. Clearing a profile field only clears the choices saved by this
endpoint. Existing item-level exclusions are retained.
`POST /preferences/not-interested` accepts `type`, `targetId`, and an
optional `reason`. The canonical types are `QUOTE`, `AUTHOR`, and `TAG`.
The mobile client’s `user` type is accepted as an alias for `AUTHOR`.

**POST Request Body**:

```typescript
{
  categories?: string[];
  hashtags?: string[];
  authors?: string[];
}
```

At least one array must be supplied; each supplied value must be an array of
strings. GET and POST return `data: { categories, hashtags, authors }`.

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Preferences updated successfully",
  "data": {
    "categories": ["Politics", "Sports"],
    "hashtags": ["news", "politics"],
    "authors": []
  }
}
```

**Error Responses**:

- `400`: Validation errors
- `401`: Invalid authentication token
- `403`: Not authorized to modify these preferences

---

### 7.5 Notifications

Notifications are enabled when `NOTIFICATIONS_ENABLED=true`. All endpoints
require a Bearer JWT and are limited to 100 requests per minute per client.

| Method and path                             | Success | Contract                                             |
| ------------------------------------------- | ------- | ---------------------------------------------------- |
| `GET /notification?cursor&limit&unreadOnly` | `200`   | `{ notifications, pagination: { cursor, hasMore } }` |
| `GET /notification/unread-count`            | `200`   | `{ unreadCount }`                                    |
| `PATCH /notification/:id/read`              | `200`   | Marks that user's notification read; repeat-safe     |
| `POST /notification/read-all`               | `200`   | `{ modifiedCount }`; repeat-safe                     |

Unauthenticated calls return `401`, throttled calls return `429`, and inaccessible
notifications return `404`. The prior `PATCH /notification/read-all` remains as
a compatibility alias. Socket.IO authenticates with `handshake.auth.token` and
emits `notification.created` with the persisted notification object. The
legacy `notification:new` event is also emitted during migration.

### 7.6 Block and Unblock

`POST /safety/block/:userId` and `DELETE /safety/block/:userId`
require a Bearer JWT and return `200` with `{ blocked: true }` and
`{ blocked: false }`, respectively. Both operations are safe to retry.
Blocking removes follows in both directions. Blocked users' quotes are
excluded from signed-in feeds and bookmarks. Following, reacting, saving,
and requoting across a block return `403`.

### 7.7 Report a User, Quote or Comment

`POST /safety/report` requires a Bearer JWT and returns `201` with
`{ reportId, status: 'PENDING' }` in `data`.

```typescript
type ReportRequest =
  | { targetType: 'user'; targetId: string; reason: string; details?: string }
  | { targetType: 'quote'; targetId: string; reason: string; details?: string }
  | { targetType: 'comment'; targetId: string; reason: string; details?: string };
```

`targetId` is a MongoDB ObjectId string. `reason` accepts up to 500
characters and `details` accepts up to 2,000. Existing clients can send
`{ username, reason? }` to report a user. Invalid input returns `400`,
an unknown target returns `404`, and a duplicate report returns `409`.
Reports remain pending for owner review regardless of their count; ten reports
no longer automatically hide a quote. A new report reopens a resolved case.
Deleted comments cannot be reported. Reporters cannot access other reports or
moderation history through this endpoint.

---

## 8. Users

### 8.1 Get User Profile

**Endpoint**: `GET /user/u/:username`  
**Authentication**: Optional Bearer JWT. For a signed-in viewer, `isBlocked` is true if either user has blocked the other.
**Rate Limit**: 30 requests per minute

**Request Parameters**:

- `username`: Username

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User retrieved successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439012",
    "username": "stevejobs",
    "firstName": "Steve",
    "lastName": "Jobs",
    "bio": "Co-founder of Apple Inc.",
    "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg",
    "stats": {
      "followerCount": 123,
      "followingCount": 45,
      "quoteCount": 67
    },
    "isFollowing": false,
    "isBlocked": false,
    "createdAt": "2026-08-15T10:30:00.000Z"
  }
}
```

**Error Responses**:

- `404`: User not found

### 8.2 Get Current User Profile

**Endpoint**: `GET /user/profile/me`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User profile retrieved successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439012",
    "username": "stevejobs",
    "email": "steve@apple.com",
    "firstName": "Steve",
    "lastName": "Jobs",
    "bio": "Co-founder of Apple Inc.",
    "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg",
    "stats": {
      "followerCount": 123,
      "followingCount": 45,
      "quoteCount": 67
    },
    "createdAt": "2026-08-15T10:30:00.000Z"
  }
}
```

### 8.3 Update Current User Profile

**Endpoint**: `PATCH /user/profile/me`  
**Authentication**: Bearer JWT  
**Rate Limit**: 10 requests per minute

**Request Body**:

```typescript
{
  firstName?: string;     // Optional, max 50 characters
  lastName?: string;      // Optional, max 50 characters
  email?: string;         // Optional, valid email format
  bio?: string;           // Optional, max 200 characters
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "User profile updated successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439012",
    "username": "stevejobs",
    "email": "steve.new@apple.com",
    "firstName": "Steven",
    "lastName": "Jobs",
    "bio": "Updated bio",
    "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs.jpg",
    "stats": {
      "followerCount": 123,
      "followingCount": 45,
      "quoteCount": 67
    }
  }
}
```

**Error Responses**:

- `400`: Validation errors
- `401`: Invalid authentication token
- `409`: Email already in use

### 8.4 Update User Avatar

**Endpoint**: `PUT /user/avatar`  
**Authentication**: Bearer JWT  
**Rate Limit**: 5 requests per hour

**Request Body**:

```
multipart/form-data
avatar: File (image/jpeg or image/png, max 5 MiB)
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Avatar updated successfully",
  "data": {
    "avatarUrl": "https://cdn.qotes.com/avatars/stevejobs_new.jpg"
  }
}
```

**Error Responses**:

- `400`: Unsupported or corrupt image
- `413`: Image exceeds 5 MiB
- `409`: Avatar changed or account became unavailable; refresh before retrying
- `401`: Invalid authentication token

### 8.5 Get Suggested Users

**Endpoint**: `GET /user/suggested`  
**Authentication**: Bearer JWT  
**Rate Limit**: 30 requests per minute

**Request Query Parameters**:

```typescript
{
  limit?: number;     // Optional, default 8, max 50
}
```

**Success Response (200)**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Suggested users retrieved successfully",
  "data": {
    "users": [
      {
        "_id": "507f1f77bcf86cd799439013",
        "username": "billgates",
        "avatarUrl": "https://cdn.qotes.com/avatars/billgates.jpg",
        "stats": {
          "followerCount": 89,
          "followingCount": 23,
          "quoteCount": 34
        },
        "isFollowing": false
      }
    ]
  }
}
```

### 8.6 Delete Current Account

`DELETE /user/profile/me` requires a Bearer JWT and returns `204`.
It deletes the account and owned content, removes bookmarks and other
account activity, revokes refresh tokens, and clears the refresh cookie.
Other users' replies are detached from deleted comments. All descendant echoes are hidden without changing their text or ancestry.
Avatar removal from Cloudinary is best effort after the database commit.

---

## 9. Observability and Launch Endpoints

All paths in this section are root-relative.

### 9.1 Health Check

GET /health (alias /system/health) returns HTTP 200 in the normal envelope,
with data containing status='ok' and timestamp. No authentication is required.

### 9.2 Readiness Check

GET /ready (alias /system/ready) returns actual HTTP 200 or 503 in the normal
envelope. Data contains ready, service, dependencies; mongodb, redis and kafka
include required, ready and state fields. MongoDB and Redis are required.
Kafka is optional. If MongoDB or Redis is unavailable, the endpoint returns
success=false, statusCode=503, data.ready=false.

### 9.3 Metrics

GET /metrics returns Prometheus text without a JSON envelope. Metrics include
qotes_process_uptime_seconds, qotes_http_requests_total,
qotes_http_average_response_time_ms, qotes_process_memory_bytes,
qotes_http_responses_total and qotes_http_route_requests_total.
GET /system/metrics retains its JSON metrics snapshot in the normal envelope.
Both require Authorization: Bearer <METRICS_TOKEN> in production; missing/invalid
credentials return 401. Restrict metrics ingress to monitoring clients. Counters
are per process and reset on restart. Mean response time is not P95.

### 9.4 Public Launch Assets

GET /.well-known/apple-app-site-association and /.well-known/assetlinks.json
return JSON without a redirect. GET /privacy, /terms, /community-guidelines,
/support, /account-deletion return HTML outside the JSON response interceptor.
Files are served from public/launch or LAUNCH_PUBLIC_DIR; missing reviewed assets
return 503 in the standard error envelope. Association files require actual signing
identities. Support and deletion pages are included; policy content and association
assets are still deployment inputs. Host them on the domain used in shared links.

### 9.5 Production Transport and Rate Limits

Production web-cookie authentication requires exact HTTPS origins in CORS_ORIGINS.
Without a configured web mode/origin, production runs native-only. REST and Socket.IO share
the allowlist. Credentialed requests allow Content-Type, Authorization,
X-Client-Platform, X-Refresh-Token and Idempotency-Key headers. HTTPS is required
except for health probes. Forwarded protocol/IP headers are trusted only from
TRUST_PROXY addresses. Browser writes from unlisted origins return 403. Refresh
cookies use HttpOnly, host-only path=/, and Secure in production.
WEB_AUTH_COOKIE_MODE=same-site uses SameSite=Lax; explicit cross-site
mode uses SameSite=None and always Secure. See docs/SETUP.md for the hosting contract.

Limits apply per client IP and per handler. Login allows 5 requests per
minute, and signup, password recovery, and password updates allow 3 each.
Refresh, quote writes, profile updates, and profile preferences allow 10.
Quote and feed reads allow 30. Reaction toggles, follows, and bookmark writes
allow 20. Exceeding a limit returns 429 in the usual error envelope.
Counters use shared Redis fixed windows. Replicas serving the same API share
the Redis connection settings. A limited response includes `Retry-After` and
`meta.retryAfter`, both in seconds.

See [launch evidence and operations runbooks](operations/LAUNCH_READINESS.md)
for probe results, recovery drills, mail, moderation, monitoring, incident response,
and staging performance/security acceptance.

---

## 10. Error Response Codes

### 10.1 Validation Errors (400)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Validation failed",
  "errors": [
    {
      "field": "text",
      "message": "Quote text must be between 10 and 500 characters"
    }
  ]
}
```

### 10.2 Authentication Errors (401)

```json
{
  "success": false,
  "statusCode": 401,
  "message": "Invalid or expired authentication token",
  "errors": []
}
```

### 10.3 Authorization Errors (403)

```json
{
  "success": false,
  "statusCode": 403,
  "message": "You do not have permission to perform this action",
  "errors": []
}
```

### 10.4 Not Found Errors (404)

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Resource not found",
  "errors": []
}
```

### 10.5 Conflict Errors (409)

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Resource already exists",
  "errors": [
    {
      "field": "username",
      "message": "Username already taken"
    }
  ]
}
```

### 10.6 Rate Limit Errors (429)

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Rate limit exceeded. Please try again later.",
  "errors": [],
  "meta": {
    "retryAfter": 30
  }
}
```

### 10.7 Server Errors (500)

```json
{
  "success": false,
  "statusCode": 500,
  "message": "Internal server error",
  "errors": []
}
```

---

## 11. Cursor Pagination

### 11.1 Cursor Format

Cursors are base64-encoded JSON strings containing pagination state:

```typescript
interface Cursor {
  id: string;
  createdAt: string;
  [key: string]: any;
}
```

**Example**:

```
eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9
```

Decoded:

```json
{
  "id": "507f1f77bcf86cd799439011",
  "createdAt": "2026-09-25T10:30:00.000Z"
}
```

### 11.2 Pagination Usage

**Initial Request**:

```
GET /feed/global?limit=10
```

**Subsequent Request**:

```
GET /feed/global?limit=10&cursor=eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9
```

**Response Meta**:

```json
{
  "meta": {
    "cursor": "eyJpZCI6IjUwN2YxZjc3YmNmODZjZDc5OTQzOTAxMSIsImNyZWF0ZWRBdCI6IjIwMjYtMDktMjVUMTA6MzA6MDAuMDAwWiJ9",
    "hasMore": true,
    "total": 150
  }
}
```

---

## 12. Webhook Events (Future)

### 12.1 Event Types

```typescript
type WebhookEvent =
  | 'quote.created'
  | 'quote.updated'
  | 'quote.deleted'
  | 'reaction.added'
  | 'reaction.removed'
  | 'user.followed'
  | 'user.unfollowed'
  | 'collection.created'
  | 'collection.updated';
```

### 12.2 Webhook Payload

```json
{
  "id": "evt_1234567890",
  "type": "reaction.added",
  "timestamp": "2026-09-25T10:30:00.000Z",
  "data": {
    "quoteId": "507f1f77bcf86cd799439011",
    "userId": "507f1f77bcf86cd799439012",
    "reactionType": "insightful"
  }
}
```

---

**Document Control**

- **Last Updated**: September 25, 2026
- **Next Review**: November/December, 2026
- **Approved By**: K.V.N. Rajasekhar (Qotes Eng. Team Head)
- **Change History**: Initial version for Phase 1 production release

## 13. Search and Comments

These routes use the application's configured API prefix and its standard success/error envelope.
Quote discussion uses comments. Reflections have no server endpoint. Requotes remain quote content.

### Search

`GET /search?q=wisdom&type=quotes&limit=20&cursor=...` accepts public requests and optional Bearer authentication.
A supplied invalid token is rejected. `q` is trimmed and must contain 1–100 characters.
`type` is `quotes` (default), `users`, or `hashtags`. `limit` is 1–100, default 20.
Each result type is requested and paginated independently.

The response data is `{ type, items, pagination: { cursor, hasMore } }`.
Quote items use the existing quote/viewer representation. User items contain only `_id`,
`username`, `firstName`, `lastName`, `avatarUrl`, `bio`, and `stats` when available.
Hashtag items are `{ tag, usageCount }`, with lowercase tags and no leading `#`.
Counts include only visible matching quotes, counting each tag once per quote.

Matching is literal and case-insensitive. Quote search covers text, attributed author and hashtags.
People search covers username and first/last names. Exact usernames rank before username prefixes,
then remaining name matches. Exact quote text ranks before other quote matches. Equal scores use
ascending `_id` ordering. Hashtags use descending usage count and ascending tag ordering.
Cursors are opaque, scoped to the query, result type and viewer. Invalid or mismatched cursors return 400.
Results exclude blocked users in either direction, banned accounts, hidden quotes, and orphaned
account-owned quotes. External quotes with no creator remain searchable. Responses are uncached
so viewer visibility and interaction state are resolved on each request. Search work has a five-second
MongoDB execution limit. Literal matching should be replaced with indexed search when measured load requires it.

### Comments and replies

| Method | Path                           | Result                                   |
| ------ | ------------------------------ | ---------------------------------------- |
| GET    | `/quotes/:quoteId/comments`    | Root comments, newest first              |
| POST   | `/quotes/:quoteId/comments`    | Create a root comment or reply, HTTP 201 |
| GET    | `/comments/:commentId/replies` | Replies to a root comment, newest first  |
| PATCH  | `/comments/:commentId`         | Edit your comment, HTTP 200              |
| DELETE | `/comments/:commentId`         | Soft-delete your comment, HTTP 204       |

`/quote/:quoteId/comments` aliases the plural quote comments route for existing singular quote URLs.
Read routes accept optional authentication. Writes require Bearer authentication and allow 20 requests
per minute per configured rate-limit identifier. All routes also use the application's read rate limit.
List queries accept `cursor` and `limit` (1–100, default 20). Cursor ordering is descending
`createdAt` and `_id`. List data is `{ comments: Comment[], pagination: { cursor, hasMore } }`.

Create bodies are `{ text, parentCommentId? }`. Edit bodies are `{ text }`.
Text is trimmed plain text with 1–2000 UTF-16 code units. Replies have one level. The parent must be
an undeleted root comment on the same quote. Hidden quotes, unavailable accounts, blocking,
and ownership are checked before performing the operation. Comment authors expose only public
identity fields. Deleted root comments remain as tombstones with `text: null` so their replies can
be read. Deleted replies are omitted. Repeated deletes by the owner succeed without decrementing again.

Comment fields are `_id`, `quote`, `author`, `text`, `parentComment`, `repliesCount`, `createdAt`,
`isEdited`, `isDeleted`, and optional `updatedAt`. `author` contains `_id`, username, names and avatar URL.
`commentsCount` on quotes counts live root comments and replies. It excludes soft-deleted comments.
`repliesCount` counts live direct replies. Counts are aggregate totals and may include authors hidden
from an individual viewer by blocking. Existing quote records can lack `commentsCount` until backfilled.

Creation requires an `Idempotency-Key` of 1–128 printable non-space ASCII characters.
The client generates it once per intended comment and reuses it for retries. The database enforces
uniqueness per author. The key, payload hash, original creation response, counters and notification
record commit in one transaction. Same key and payload replay the original response, including after
edits or soft deletion. A different quote, parent or text under the same key returns 409. An unresolved
concurrent duplicate returns 409 and can be retried with the same key. Keys remain with the comment
until account data is deleted. Refresh the comment list to obtain later edits/deletion state.

When `NOTIFICATIONS_ENABLED=true`, comment/reply notifications are persisted in the comment transaction,
excluding self-notifications. Socket delivery is attempted after commit. Offline users retrieve the
persisted notification from their inbox. Deleting a comment marks its notifications deleted.

MongoDB transactions require a replica set. The unique partial comment index on `{ author, requestKey }`
and the comment list compound index must exist before accepting writes. Legacy comments have no
request keys and remain readable. Existing comment/reply counters should be reconciled against live
comments when enabling this API for legacy data.

For existing data, run `node scripts/reconcile-comment-counts.cjs` before enabling the comments UI.
This uses `MONGO_URI`, creates the required comment indexes and reconciles quote/comment counters in
one transaction. It is safe to repeat. Schedule a maintenance window for a large legacy dataset,
since reconciliation writes every quote and comment. Restart API/cache instances afterward if
cached quote counters predate reconciliation. The script does not delete comments or convert requotes.
Quote searches beginning with `#` browse that exact hashtag, accepting stored tags with or without
the prefix. For example, `GET /search?q=%23wisdom&type=quotes` lists quotes tagged `wisdom`.

## 14. Activity and safety settings

All routes below require Bearer authentication. They use the standard response envelope.
Activity is a persisted in-app inbox; it does not require an open socket.

| Method | Path                                    | Data / behavior                                                                               |
| ------ | --------------------------------------- | --------------------------------------------------------------------------------------------- |
| GET    | `/notification?cursor&limit&unreadOnly` | `{ notifications, pagination }`; limit 1–50, default 20; unreadOnly is `true` or `false`      |
| GET    | `/notification/unread-count`            | `{ unreadCount }`, excluding deleted and bidirectionally blocked senders                      |
| PATCH  | `/notification/:id/read`                | Mark an owned, undeleted notice read                                                          |
| POST   | `/notification/read-all`                | `{ modifiedCount }`; mark all owned notices read                                              |
| DELETE | `/notification/:id`                     | Soft-dismiss an owned notice; updates the unread count                                        |
| GET    | `/safety/blocks?cursor`                 | `{ blocks: [{ _id, user: { _id, username, avatarUrl? }, createdAt }], pagination }`           |
| DELETE | `/safety/block/:userId`                 | `{ blocked: false }`; idempotent unblock, without restoring follow relationships              |
| GET    | `/preferences/not-interested?cursor`    | `{ preferences: [{ _id, type, targetId, reason, label, createdAt, updatedAt }], pagination }` |
| DELETE | `/preferences/not-interested/:id`       | `{ removed: true }`; idempotently remove only the caller's exclusion                          |

All three lists order by descending `createdAt, _id`, with opaque compound cursors.
Safety lists return 20 rows per page. Malformed IDs/cursors return 400.
An exclusion type is `QUOTE`, `AUTHOR`, or `TAG`; legacy input `USER` maps to `AUTHOR`.
Exclusion IDs identify the preference to delete; blocked account IDs identify the user to unblock.
Preference saves validate and lock the active caller and existing quote/account target in a transaction.

Activity fields are `_id, sender, type, message, referenceId?, referenceType?, metadata,
isRead, isDeleted, createdAt, updatedAt`. Populated senders expose only public identity fields;
a missing sender is permitted when rendering an existing notice.
Types retain their existing wire names: `LIKE_QUOTE` (all five reactions),
`COMMENT_QUOTE`, `REPLY_COMMENT`, `FOLLOW_USER`, `REQUOTE_QUOTE`, `MENTION_USER`, `SYSTEM`.
For comment/reply notices, `metadata.quoteId` is the navigation target.
Quote references navigate to the quote; follow references navigate to the sender's profile.
The current client polls the inbox/badge every 30 seconds and refreshes after read/dismiss operations.
Socket delivery is best effort after commit; cross-process socket fan-out and device push are outside this implementation.

Set `NOTIFICATIONS_ENABLED=true` to produce Activity events (the example environment enables it).
Follow/reaction/echo/mention events commit with their originating action; self events are skipped.
Reaction intent replay does not produce another notice. Changing a reaction replaces its prior notice;
removing a reaction or unfollowing removes the corresponding obsolete notice.
The inbox and unread count apply the same bidirectional block filter.

Quote deletion immediately marks the quote unavailable and persists a cleanup job.
Bounded transactional batches remove its comments, reactions/replay records, bookmarks,
content exclusions, reports/statistics and related Activity records. Acceptance decrements the parent echo count once.
Dependent echoes remain hidden, with affected caches invalidated.
Account deletion also removes reaction replay records and decrements report totals for surviving targets.
Existing moderation decisions remain in force after a reporter deletes their account.
Follower/following lists preserve public lean user fields and omit missing, banned or blocked members.
Standalone notification, scheduled and content-sync workers connect to MongoDB before processing jobs.
MongoDB transactions require a replica set. These changes do not rewrite existing production data.

## Avatar safety, request bounds, and deletion policy (2026-12-12)

- Signup and PUT /user/avatar accept one multipart field named `avatar`: JPEG or PNG,
  at most 5 MiB. MIME and file signatures must agree; Cloudinary must decode the image
  before its URL is saved. Unsupported/corrupt images return 400; oversized files return 413. Multipart fields are limited to 10 fields, 16 KiB per field, and 11 total parts.
- Avatar replacement uploads first, then commits a compare-and-set database transaction
  against the previous URL, then removes the old image. Concurrent replacement/account
  deletion returns 409 and cleans the unused upload. Definite database failure preserves
  the old image and compensates the new upload. An unknown transaction commit outcome
  retains the new image to avoid deleting an image the account may reference; cleanup
  failures are logged and do not undo a committed replacement. Temporary files are cleaned
  on success and rejection. PUT /user/avatar permits 5 attempts per hour.
- User suggestion pages accept integer limit 1–50 (default 8). Following, followers,
  echoes, and Activity pages accept integer limit 1–50 (default 20). Cursors are at most
  512 characters. Empty, partial, fractional and out-of-range limits return 400.
  Activity unreadOnly accepts only `true` or `false`.
- User routes have the shared default 100 requests/minute except explicit overrides:
  profile/preferences writes and preference reads 10/minute; follow state 20/minute;
  avatar replacement 5/hour. Safety and exclusion lists default to 30/minute; block and
  unblock 20/minute; report and exclusion save 10/minute; exclusion delete 20/minute.
  Redis-backed limits return 429 and Retry-After and count rejected attempts as well.
- Preference categories allow 50 unique strings (100 characters each), hashtags and
  authors 100 unique strings each (128 characters each). Quote author/category are at
  most 100 characters; taggedUsers allows 20 unique account IDs. Login identifier is
  at most 254 characters, existing passwords 1024 characters, body refresh tokens 4096.
- Deleting a quote or its owner's account hides every descendant echo, including echoes
  with commentary, without detaching ancestry or converting an echo to an original.
  Other users' echo text and associated records remain stored but unavailable. Related
  Activity links are removed, and descendant caches are invalidated after commit.
  These rules apply to future deletions; previously detached echoes are not reconciled.

## Activity visibility and authentication contract (2026-12-13)

Activity list/read/read-all, REST unread counts, worker/socket delivery, and socket
unread counts share one implementation. Hidden quote/echo IDs are excluded from
Quote references, Comment references on those quotes, and metadata.quoteId or
metadata.originalQuoteId (string and ObjectId forms). Quotes owned by a banned or
bidirectionally blocked account are also excluded. Visibility is applied before
pagination/counting and rechecked before realtime delivery, including transactional
follow/reaction/echo/mention events. Stored notices remain available if the content
becomes visible again; they are not destructively removed by these read filters.

Socket events use the authenticated user room. notification:count is computed using
the same query as GET /notification/unread-count after connection/registration,
delivery, read/read-all, and dismissal. notification.created and the legacy
notification:new alias remain available. Counts are snapshots; clients can refetch
REST after external moderation/block/content changes. Cross-process realtime fan-out
still requires a Socket.IO adapter; the persisted REST inbox remains authoritative.

POST /auth/forgot-password returns HTTP 200 with the same generic message and empty
data for registered and unregistered valid emails, after persisting a recovery job.
Lookup and provider delivery run in the notification worker, independently of the
NOTIFICATIONS_ENABLED Activity flag. The existing 3/minute throttle remains.
Queue failure or a five-second enqueue timeout returns the same 503 for every
valid email; a timed-out enqueue may still persist later, so retries can result
in duplicate email. Invalid email syntax still returns 400. Tokens are generated
at delivery, last 15 minutes and remain bound to the current password. See the
Phase 2 hosting and durability requirements below.

Production web-cookie modes require explicit HTTPS CORS_ORIGINS, with no wildcard
or Render-host fallback. WEB_AUTH_COOKIE_MODE=native-only allows startup without a
frontend origin and disables credentialed CORS and browser cookie login/refresh.
It is the production default only when both the mode and CORS_ORIGINS are absent.
Native clients must send X-Client-Platform: native; login/refresh return refresh
tokens in JSON without setting cookies, and ignore stale refresh cookies in favor
of body/header tokens. Browser cookie login/refresh in native-only mode returns
503 before session mutation. Development still defaults to same-site.
The same cookie options apply to web login/refresh and cookie clearing on logout,
password updates and account deletion. cross-site mode requires an
allowlisted Origin on cookie-bearing writes; originless native token-body requests
remain supported. Browser privacy settings may still block third-party cookies.

## Phase 1 request safety (2026-12-15)

`POST /quote` accepts a non-null `parentQuoteId` only when `isRequote` is `true`.
Originals may omit the parent or send `null`. Echoes require a valid parent ID.
Invalid combinations return 400 before creation; the service also enforces the rule.
Historical malformed records are not automatically changed.

Socket.IO retains `register:user`, `notification:read`, existing notification events,
and the authenticated user room. Registration requires the caller's own account ID;
read requests require a valid notification ID, with ownership checked by the service.
Null, malformed, foreign-registration and unknown events are rejected safely.

Socket messages are limited to 4 KiB. Redis-backed limits allow 10 authenticated
connection attempts per account per minute and 30 application events per account
per minute, shared across that account's sockets. Invalid application events count
toward the limit. Exceeding the event limit rejects the event and disconnects the
socket. At most five active sockets per account are allowed in the current single
API process. Rejected events emit the existing `error` event with a safe message;
event throttling includes `retryAfter` in seconds when delivered before disconnect.
Redis failure rejects events without performing the requested operation. Tokens
are rechecked on accepted events and every 15 seconds while idle.

Run `npm test` (or `npm run test:unit`) for the full suite, including local HTTP and
WebSocket tests. Run `npm run typecheck` separately for source and test type checks.
Tests transpile individual TypeScript modules through ts-jest; this does not replace
type checking. Redis integration tests require an isolated `TEST_REDIS_URL` and are
skipped when it is unset.

For a read-only historical ancestry audit, explicitly set `MONGO_URI` to the intended
database (prefer a read-only database account), then run:

```sh
node scripts/audit-quote-ancestry.cjs
```

The command does not load `.env`, create indexes, or repair records. It streams
originals with parent pointers, reports a count and at most 20 ID-only samples,
and counts echoes with missing/null parents. It is not a full ancestry-chain audit.
Review any findings and related counters before a separate repair or restoration.

## Phase 2 account reliability (2026-12-15)

Access and refresh tokens now require a nonnegative integer credential version
(`cv`) and a session ID. Existing tokens without these claims are rejected:
all users must log in once after deployment. Existing users without a stored
credentialVersion are treated as version zero; no bulk user migration is needed.
The field is excluded from ordinary user reads. Password changes and resets
increment it atomically with the password using the existing compare-and-set
condition. Old tokens fail HTTP/socket authentication and refresh even if Redis
contains stale session state or the API restarts. Idle sockets recheck within
15 seconds. Previously authorized in-flight requests may finish.

Redis sessions still allow one active login per account. Legacy refresh imports
and legacy access-token fallback are removed. Logout removes only its matching
session, preserving a newer login. Credential versions make password revocation
independent of a second Redis write. Redis reconnects indefinitely with a delay
capped at three seconds; API commands retain three retries per request.

Recovery jobs store the submitted email, never a precomputed reset token. The
worker looks up the account and uses the existing Brevo delivery helper to mint
and send the link near delivery. Missing/banned accounts are skipped. Provider
failures propagate for up to three attempts with exponential backoff. Job payloads,
reset links and provider response bodies are excluded from worker/application
logs. Completed jobs are retained for an hour and failed jobs for a day.
Retries provide at-least-once processing; exactly-once email is not promised.

### Required worker hosting

Deploy the API and a separate notification worker from the same revision. Build
with `npm run build`; start the worker with `npm run start:notification-worker`
(`node dist/workers/notification.worker.js`). The API and worker must share
`MONGO_URI`, `REDIS_URL`, `JWT_SECRET`, the HTTPS reset-page `LOCALHOST`
(the API can use its Render URL fallback), `BREVO_API_KEY` and sender `EMAIL`.
Set LOCALHOST explicitly on a background worker to the same working HTTPS reset
page host; a worker's own Render hostname is not the reset page. Keep the worker's
JWT_SECRET identical to the API or reset links will not validate. Notification
Activity may remain disabled; recovery still runs. Start and monitor the worker
before directing recovery traffic to the updated API.
Retire the old API revision during the credential-version cutover; avoid serving
old and new authentication code together or rolling back to code that ignores cv.

Use persistent Redis with a no-eviction policy. The queue survives API/worker
restarts only while Redis retains its data; it does not replace Redis backups.
The worker uses a separate Redis connection with unlimited command retries and
waits for active jobs during SIGTERM/SIGINT shutdown. Abrupt termination can
cause a stalled job to be retried by the next worker. Monitor worker availability,
failed jobs and queue age, since API readiness does not prove a consumer is running.
Never inspect or publish recovery job payloads as part of public diagnostics.

`npm test` includes isolated recovery/auth/provider tests. Set an isolated
`TEST_REDIS_URL` to exercise cross-client rotation and persisted-job restart
checks. Live email delivery, Redis outage recovery, abrupt worker termination
and Render configuration need staging verification before claiming production
recovery readiness. Reconciliation and multi-instance work remain in
later phases.

## Owner moderation (Phase 3)

Set `MODERATION_OWNER_ID` on the API to your account's stable 24-character MongoDB
user ID. All `/admin` routes require a valid, active Bearer session belonging to
that exact ID. Missing or invalid configuration denies access. Username, email,
client-supplied roles and request bodies cannot grant moderation privileges.
No owner account or deployment setting is automatically changed by this update.

These backend endpoints use the standard response envelope with results in `data`:

| Method and path                        | Result                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `GET /admin/reports`                   | `{ cases, pagination }`, default `status=PENDING`; also accepts `RESOLVED` |
| `GET /admin/reports/:caseId`           | `{ case, target, reports, pagination }`; target may be null after deletion |
| `GET /admin/reports/:caseId/history`   | `{ actions, pagination }` for that case                                    |
| `GET /admin/history`                   | `{ actions, pagination }` across all cases, including deleted cases        |
| `POST /admin/reports/:caseId/decision` | HTTP 200, `{ status: 'RESOLVED', action }` audit record                    |

`caseId` is the `ReportStats._id` returned by the owner queue, **not** the
`reportId` returned to the reporter. Queue, report detail and history support
`cursor` and `limit` (default 20, range 1–50), ordered by descending `_id`.
Reads permit 30 requests/minute per route/IP; decisions permit 10/minute.
Invalid IDs/input return `400`, missing cases/targets `404`, unauthorized sessions
`401`, other accounts or unavailable owner configuration `403`, and excess requests `429`.

Decision body: `{ "action": "HIDE_QUOTE", "reason": "Reviewed harassment" }`.
The trimmed reason is required, 1–2,000 characters. Unknown fields (including
`actor`) are rejected. Actor identity always comes from the verified session.

| Action           | Required case type | Effect                                                             |
| ---------------- | ------------------ | ------------------------------------------------------------------ |
| `DISMISS`        | Any                | Resolve without changing content/account state                     |
| `HIDE_QUOTE`     | `QUOTE`            | Set the independent moderator-hidden flag                          |
| `RESTORE_QUOTE`  | `QUOTE`            | Clear moderator/legacy system hiding after ancestry validation     |
| `REMOVE_COMMENT` | `COMMENT`          | Blank and tombstone the comment; retain replies                    |
| `SUSPEND_USER`   | `USER`             | Ban the account, revoke old credentials and disconnect its sockets |
| `RESTORE_USER`   | `USER`             | Unban the account; previously revoked sessions remain invalid      |

Each decision, case resolution and audit insertion share one MongoDB transaction.
The audit stores actor, case, target/type, action, reason and timestamp; there are
no audit edit/delete endpoints. Audit records survive target/account/case deletion.
The owner cannot suspend or restore their own account. Repeat state changes do
not repeatedly decrement counters or revoke credentials; each accepted review
still creates an audit entry. A later report can reopen a resolved case.

Moderator hiding is separate from deletion/legacy system hiding. Feeds, search,
profiles, bookmarks, quote detail, new echoes/interactions, Activity and unread
counts respect it. Authors can still edit or delete their own hidden quotes;
editing does not clear either hiding flag. Echo commentary can remain visible with `parentUnavailable: true`
and no original text when its source is hidden. Restoration never recreates
deleted content: missing/banned creators, missing/hidden ancestors, cycles,
malformed original parent links or unsupported ancestry return `409`.
Comment removal reuses author deletion's counter and Activity cleanup, including
reply counts, and rejects idempotency replay of the removed comment text.
There is no comment restoration endpoint.

Existing system-hidden quotes are preserved until explicit owner review. Use the
pending/resolved report queues to review legacy cases; report an existing target
to create a case if necessary. No bulk visibility repair runs automatically.
Deploy the new report queue index `{ status: 1, _id: -1 }` and audit index
`{ caseId: 1, _id: -1 }` through the usual MongoDB index procedure if automatic
index creation is disabled. This phase supplies the REST contract; an owner UI,
live database transaction verification and production rollout are separate work.

## Bounded cleanup and counter reads (Phase 4)

### Deletion acceptance and visibility

`DELETE /quote/:id` still returns HTTP 200 through the existing envelope, with
`data: { _id, deletionPending: true }`. `DELETE /user/profile/me` retains HTTP 204
and clears the refresh cookie. These responses acknowledge durable **logical**
deletion; physical cleanup runs afterward. A quote retry while its tombstone is
present succeeds without another counter decrement; after physical removal it
returns 404. Account deletion immediately disables authentication, increments
the credential version and disconnects sockets, so its old session cannot retry.

Acceptance and its MongoDB job commit in one transaction. Quote/user tombstones
make new reads and interactions unavailable before cleanup starts. Quote feeds,
search, profiles, bookmarks, preferences, detail, comments, reactions and Activity
also check echo ancestry. Deleted/missing sources make dependent echoes entirely
unavailable, including their commentary. This differs from moderator hiding,
where otherwise available commentary can still show `parentUnavailable: true`.
Legacy cycles and chains beyond 20 ancestors fail closed; no bulk legacy repair
runs automatically. Mutation ancestry is locked in the transaction to serialize
it with quote/account deletion. Owner moderation cannot restore deletion tombstones.

Deleted-account comments on surviving quotes become anonymous, blank tombstones;
their replies remain accessible. Stored creation-replay text is removed. Comment,
reply, follow, bookmark, report and reaction counter adjustments commit with the
corresponding cleanup batch, so rollback/restart cannot apply the same decrement
twice. Existing moderation decisions and audit records survive reporter deletion.
Totals that depend on cleanup converge as batches finish; deletion acceptance does
not promise that all related physical rows/counters have already been purged.

### Running and observing cleanup

The **single API process** starts a MongoDB-backed deletion runner automatically;
no Redis/BullMQ deletion queue or extra deletion worker is required. Keep the
existing notification worker for recovery mail. Start the API using `npm start`
from the built revision. SIGTERM/SIGINT stop scheduling and wait for the active
batch. Every transaction processes at most 50 selected records. Descendant and
retained-echo comment scans checkpoint an `_id` cursor; draining stages select and
delete bounded ID sets. A fresh API resumes pending jobs from `deletionjobs`.
Cleanup progresses while the API is running; hosting sleep or downtime delays
progress until it wakes or restarts.

The runner schedules its next batch after 100 ms when busy and polls every five
seconds when idle. Failed jobs retain their phase/cursor and retry after 30 seconds;
failure logs contain no content or recovery payloads. Managed avatar removal has
a ten-second deadline and runs after database content cleanup, before removing
the final banned user tombstone. Cloudinary failures therefore do not prevent
cleanup of comments, quotes and counters; the remaining account/avatar job retries.
An external delete may finish after its deadline; retrying the same public ID is
idempotent. Account email/username remain reserved until the final tombstone is removed.

Monitor pending count and oldest `createdAt` in `deletionjobs`, plus `failedAttempts`,
`lastFailureAt`, `phase` and `dueAt`. API health alone does not establish cleanup
progress. `attempts` counts committed batch attempts. Completed job records expire
after seven days; pending records never expire. Preserve this collection in backups.
Do not reorder numeric job phases, roll back to code that ignores deletion
visibility, or run multiple deletion runners without coordinating a job migration.
Multiple API instances and production recovery/load validation remain later phases.

When automatic indexes are disabled, create the schema indexes through the usual
MongoDB deployment procedure before enabling deletion traffic:

- `deletionjobs`: unique `{ kind: 1, targetId: 1 }`, pending scan
  `{ completedAt: 1, dueAt: 1, _id: 1 }`, and TTL `{ completedAt: 1 }` with 604800 seconds.
- `quotes`: `{ creator: 1, deletionMode: 1 }`, `{ parentQuoteId: 1, _id: 1 }`.
- `comments`: `{ quote: 1, _id: 1 }`, `{ likes: 1 }`.
- `reactions`: `{ user: 1 }`; `reactiontoggles`: `{ quote: 1 }`.
- `notifications`: `{ 'metadata.quoteId': 1 }`, `{ 'metadata.originalQuoteId': 1 }`.

Other cleanup lookups reuse existing author, recipient, sender, reference, owner,
follow, collection, preference and report indexes. Batch draining avoids a global
sort; cursor-based descendants use the matching compound index.
Activity lists, unread counts and read-all use the same deletion check over pages
of 100 notices. This bounds memory, but counts/read-all still scan the eligible
inbox and ancestry; large inbox latency and existing visibility ID sets must be
measured in Phase 5 before claiming Twitter-scale capacity.

### Cache and reaction work

Pattern invalidation now uses Redis `SCAN MATCH ... COUNT 200` and `UNLINK` in
groups of at most 200 keys. Empty scan pages do not end the scan. COUNT is a hint;
each unlink command remains bounded even if a scan page is larger. Invalidation
is best effort and non-atomic; concurrent cache writes may survive until their TTL.
It still walks the matching keyspace incrementally. Redis 4 or newer is required.

Reaction mutations use the quote's updated counter map in the same transaction
as the reaction and replay record. Breakdown reads use that stored map too; neither
path aggregates all reactions for a popular quote. Response types, the five reaction
names, totals and retry semantics remain compatible. Keep the deprecated Kafka
reaction persistence worker stopped when using the Nest transactional write path.

Check historical counter drift before rollout using the streamed, read-only command:

```powershell
node scripts/reconcile-reaction-counts.cjs
```

Set `MONGO_URI` explicitly; the script does not load `.env` or create indexes.
An intentional `--apply` repairs one quote per transaction against the reaction
records; it requires a replica set and serializes with live counter writers.
Progress logs contain counts and the last completed quote ID only. Resume with
`--after=<checkpoint>`; no repair has been run against production by this phase.
Dry-run results during concurrent writes are advisory. Cache counts may need to
expire after a manual repair; normal API counter reads use MongoDB directly.

`npm test` includes isolated failure/restart, counter, deadline, visibility and
scan-bound regressions. Optional `TEST_MONGO_URI` tests create/drop a uniquely named
`qotes_phase4_test_*` database for real transaction rollback and contention checks;
use a dedicated test replica set. `TEST_REDIS_URL` enables the existing isolated
Redis checks. These fixtures and operation bounds do not establish production
throughput or a supported capacity target; representative infrastructure benchmarks
and recovery drills belong to Phase 5. See the [Phase 5 local evidence and release
runbook](PHASE5_RELEASE.md) for the isolated runner, measurement limits and release gates.
