"""Library metadata and reader state survive repository reloads."""
from uuid import uuid4
import pytest
from test_collections import client, upload
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository


def test_metadata_search_filter_and_pagination(client):
    a, b = upload(client), upload(client)
    response = client.patch(f'/api/v1/documents/{a}', json={
        'title': '  Quantum Mechanics ', 'authors': [' Alice ', 'Alice'], 'tags': ['Physics']})
    assert response.status_code == 200
    assert response.json()['title'] == 'Quantum Mechanics'
    assert response.json()['authors'] == ['Alice']
    assert client.patch(f'/api/v1/documents/{b}', json={'title': 'Algebra'}).status_code == 200
    for query in ['quantum', 'ALICE', 'physics']:
        result = client.get('/api/v1/documents', params={'query': query}).json()
        assert result['total'] == 1
        assert result['items'][0]['document_id'] == a
    assert client.get('/api/v1/documents', params={'tag': 'PHYSICS', 'status': 'uploaded', 'source_format': 'pdf'}).json()['total'] == 1
    result = client.get('/api/v1/documents', params={'sort_by': 'title', 'order': 'asc', 'limit': 1, 'offset': 1}).json()
    assert result['total'] == 2
    assert result['items'][0]['document_id'] == a
    reopened = SQLiteDocumentRepository(client.repo.database_path)
    assert reopened.get(a).title == 'Quantum Mechanics'
    assert reopened.get(a).metadata['authors'] == ['Alice']
    assert client.patch(f'/api/v1/documents/{a}', json={'tags': []}).json()['authors'] == ['Alice']
    assert client.patch(f'/api/v1/documents/{a}', json={'title': None}).json()['title'] is None


def test_progress_persistence_validation_and_cleanup(client):
    doc = upload(client)
    route = f'/api/v1/documents/{doc}/progress'
    assert client.get(route).json()['updated_at'] is None
    saved = client.put(route, json={'page_number': 2, 'position': .45})
    assert saved.status_code == 200
    assert client.get(route).json() == saved.json()
    assert SQLiteDocumentRepository(client.repo.database_path).get(doc).metadata['reading_progress']['position'] == .45
    for body in [{'page_number': 0}, {'position': 1.1}, {'position': -1}, {'extra': True}]:
        assert client.put(route, json=body).status_code == 422
    record = client.repo.get(doc)
    record.metadata['page_count'] = 3
    client.repo.save(record)
    assert client.put(route, json={'page_number': 4}).status_code == 400
    assert client.get(route).json() == saved.json()
    assert client.delete(f'/api/v1/documents/{doc}').status_code == 204
    assert client.get(route).status_code == 404


def test_invalid_metadata_is_atomic(client):
    doc = upload(client)
    route = f'/api/v1/documents/{doc}'
    for body, status in [({}, 400), ({'title': '  '}, 422), ({'authors': None}, 422),
                         ({'tags': [' ']}, 400), ({'status': 'indexed'}, 422)]:
        assert client.patch(route, json=body).status_code == status
    assert client.get(route).json()['title'] is None
    assert client.patch(f'/api/v1/documents/{uuid4()}', json={'title': 'Missing'}).status_code == 404
    assert client.get('/api/v1/documents', params={'sort_by': 'filepath'}).status_code == 422
